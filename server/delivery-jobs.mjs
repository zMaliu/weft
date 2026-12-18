import {mkdir,readdir,readFile,stat,unlink} from 'node:fs/promises';
import {join} from 'node:path';
import {atomic} from '../src/v2/history.mjs';
import {safeText} from '../src/v2/redact.mjs';

const idPattern=/^job_[a-f0-9]{32}$/;
const projectPattern=/^[a-z0-9][a-z0-9_-]{0,63}$/i;
const resultLifetime=14*86400000;
const stages=['queued','preparing','checking','initializing','branch_prepared','branch_created','commit_created','pull_created','saved'];
const branchName=value=>typeof value==='string'&&value.length>0&&value.length<=240&&
  !/[\x00-\x20\\~^:?*\[]/.test(value)&&safeText(value)===value;
const safeField=value=>typeof value==='string'&&safeText(value)===value;
const ref=value=>typeof value==='string'&&/^[a-f0-9]{40}$/i.test(value);
const baselineRevs=value=>value&&Object.fromEntries(['requirements','framework','interfaces','architecture'].map(k=>[k,Number(value[k])||0]));

export function createDeliveryJournal(directory,{clock=Date.now}={}){
  const active=new Map();
  let cleanedAt=-Infinity;
  const file=id=>join(directory,id+'.json');
  async function load(id){
    if(typeof id!=='string'||!idPattern.test(id))return null;
    try{return JSON.parse(await readFile(file(id),'utf8'));}
    catch(e){if(e.code==='ENOENT')return null;throw e;}
  }
  const readView=(row)=>row?.status==='running'&&!active.has(row.id)?
    {...row,status:'interrupted',finishedAt:row.updatedAt}:row;
  async function purge(){
    if(clock()-cleanedAt<3600000)return;
    cleanedAt=clock();
    await mkdir(directory,{recursive:true,mode:0o700});
    const files=await readdir(directory);
    for(const name of files){
      const id=name.slice(0,-5);
      if(!name.endsWith('.json')||!idPattern.test(id)||active.has(id))continue;
      const path=join(directory,name);
      const info=await stat(path).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
      if(info&&clock()-info.mtimeMs>resultLifetime)await unlink(path).catch(e=>{if(e.code!=='ENOENT')throw e;});
    }
  }
  async function start({id,kind,project,taskId,actorId,repo,pr,baseline}){
    if(!idPattern.test(id)||!projectPattern.test(project))throw new Error('交付作业编号不合法');
    await purge();
    const at=clock();
    let row={id,kind,project,actorId,startedAt:at,updatedAt:at,status:'running',stage:'queued',
      ...(safeField(taskId)&&taskId.length<=64?{taskId}:{}),
      ...(safeField(repo)&&/^[\w.-]+\/[\w.-]+$/.test(repo)?{repo}:{}),
      ...(baseline?{baseline:baselineRevs(baseline)}:{}),
      ...(Number.isSafeInteger(pr)&&pr>0?{pr}:{})};
    async function write(next){
      await atomic(file(id),next);
      row=next;
    }
    await write(row);
    active.set(id,row);
    return {
      async checkpoint(stage,{branch,base,commit,pr,baseline}={}){
        if(!stages.includes(stage)||stages.indexOf(stage)<stages.indexOf(row.stage)||row.status!=='running')throw new Error('交付作业阶段不合法');
        await write({...row,stage,updatedAt:clock(),...(branchName(branch)?{branch}:{}),...(branchName(base)?{base}:{}),
          ...(ref(commit)?{commit}:{}),...(Number.isSafeInteger(pr)&&pr>0?{pr}:{}),...(baseline?{baseline:baselineRevs(baseline)}:{})});
        active.set(id,row);
      },
      async finish(status){
        const at=clock();
        try{await write({...row,updatedAt:at,finishedAt:at,status:status==='done'?'done':'error'});}
        finally{active.delete(id);}
      },
    };
  }
  async function read(id){
    const row=active.get(id)||await load(id);
    return row&&clock()-row.updatedAt<=resultLifetime?readView(row):null;
  }
  async function list(project){
    const files=await readdir(directory).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
    const rows=[];
    for(const name of files){
      if(!name.endsWith('.json'))continue;
      const row=await read(name.slice(0,-5));
      if(row?.project===project)rows.push(row);
    }
    return rows.sort((a,b)=>b.updatedAt-a.updatedAt);
  }
  return {start,read,list};
}

export function jobRecord(row){
  const {id,kind,project,taskId,startedAt,updatedAt,finishedAt,status,stage,repo,branch,base,commit,pr}=row;
  return {id,kind,project,taskId,startedAt,updatedAt,finishedAt,status,stage,repo,branch,base,commit,pr};
}
