import {appendFile,mkdir,readFile,readdir} from 'node:fs/promises';
import {join,dirname} from 'node:path';
import {EventEmitter} from 'node:events';
import {AGENT_DIR} from '../../src/v2/store.mjs';
import {atomic} from '../../src/v2/history.mjs';

export const bus=new EventEmitter();
bus.setMaxListeners(0);
const writes=new Map();
export async function serialize(key,fn){
  const prev=writes.get(key)||Promise.resolve();
  const task=prev.catch(()=>{}).then(fn);
  writes.set(key,task);
  try{return await task;}finally{if(writes.get(key)===task)writes.delete(key);}
}

const path=(kind,id)=>join(AGENT_DIR,kind,id+'.json');
export async function get(kind,id){
  if(!/^(?:t|r|ap|q|ck)_[0-9a-f]{8}$/.test(id||''))return null;
  try{return JSON.parse(await readFile(path(kind,id),'utf8'));}
  catch(e){if(e.code==='ENOENT')return null;throw e;}
}
export const put=(kind,data)=>atomic(path(kind,data.id),data);
export async function list(kind){
  const names=await readdir(join(AGENT_DIR,kind)).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
  return (await Promise.all(names.filter(n=>n.endsWith('.json')).map(n=>get(kind,n.slice(0,-5))))).filter(Boolean);
}
const tails=new Map();
const eventPath=id=>join(AGENT_DIR,'events',id+'.jsonl');
export async function events(id){
  const raw=await readFile(eventPath(id),'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e;});
  return raw.split('\n').filter(Boolean).flatMap(line=>{
    try{return [JSON.parse(line)];}catch{return [];}
  });
}
export function append(thread,runId,type,actor,data){
  return serialize('events:'+thread.id,async()=>{
    const latest=await get('threads',thread.id);
    const diskSeq=tails.get(thread.id)??((await events(thread.id)).at(-1)?.seq||0);
    const event={seq:1+Math.max(thread.lastSeq||0,latest?.lastSeq||0,diskSeq),at:new Date().toISOString(),runId,type,actor,data};
    const json=JSON.stringify(event);
    if(Buffer.byteLength(json)>32768)event.data={truncated:true,summary:'内容超出时间线大小上限'};
    const file=eventPath(thread.id);
    await mkdir(dirname(file),{recursive:true,mode:0o700});
    await appendFile(file,'\n'+JSON.stringify(event)+'\n',{mode:0o600});
    tails.set(thread.id,event.seq);
    const updates=type==='thread.updated'?{title:thread.title,customTitle:thread.customTitle,customArchived:thread.customArchived,archived:thread.archived,projectId:thread.projectId}:{};
    await put('threads',{...(latest||thread),...updates,lastSeq:event.seq,lastEventAt:event.at,updatedAt:event.at});
    thread.lastSeq=event.seq;
    bus.emit(thread.id,event);
    return event;
  });
}

export function pointThread(thread,patch){
  return serialize('events:'+thread.id,async()=>{
    const latest=await get('threads',thread.id)||thread;
    Object.assign(thread,latest,patch);
    await put('threads',thread);
  });
}

export {safeText} from '../../src/v2/redact.mjs';
