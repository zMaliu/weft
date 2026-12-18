#!/usr/bin/env node
import { connect } from 'node:net';
import { fileURLToPath } from 'node:url';
import { access, copyFile, lstat, mkdir, readFile, readdir, realpath, rename, rm, chmod } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { tmpdir } from 'node:os';
import { atomic } from '../src/v2/history.mjs';
import { migrateProject, projectCounts, sha, verifyProject } from '../src/v2/migration.mjs';
import { alternateThreadId, seedId, seedThread } from '../src/v2/agent-seed.mjs';

const app = fileURLToPath(new URL('..', import.meta.url));
const serverRoot = resolve(app,'../..');
const live = await realpath(join(app,'data/v2')).catch(() => join(app,'data/v2'));
const args = process.argv.slice(2);
const opt = key => {const i=args.indexOf(key);return i<0?undefined:args[i+1];};
const root = await realpath(resolve(opt('--data-dir') || join(app,'data/v2')));
const output = resolve(opt('--backup-dir') || join(serverRoot,'deploy/backups','loom-agent-'+new Date().toISOString().replace(/[:.]/g,'-')));
const mark = join(root,'agent','migration.json');
const read = async path => JSON.parse(await readFile(path,'utf8'));
const exists = name => access(name).then(()=>true,()=>false);
const nested = (base,path) => {const rel=relative(base,path);return rel===''||(!rel.startsWith('..'+sep)&&rel!=='..'&&!isAbsolute(rel));};

function openPort(){
  return new Promise((done,reject)=>{
    const socket=connect(3410,'127.0.0.1');
    socket.once('connect',()=>{socket.destroy();done(true);});
    socket.once('error',e=>e.code==='ECONNREFUSED'?done(false):reject(e));
    socket.setTimeout(2000,()=>socket.destroy(new Error('无法确认 Weft 已停止')));
  });
}
async function validateWrite(){
  if(root!==live){
    if(!nested(await realpath(tmpdir()),root)||root===await realpath(tmpdir())) throw new Error('演练数据目录必须位于系统临时目录内');
    if(!opt('--data-dir'))throw new Error('演练必须显式指定 --data-dir');
    return;
  }
  if(!await exists(join(serverRoot,'deploy/run/loom.off'))||await openPort())throw new Error('真实迁移要求 Weft 已停止并停用自动重启');
  const pid=Number(await readFile(join(serverRoot,'deploy/run/loom.pid'),'utf8').catch(()=>''));
  if(pid>1){
    try{process.kill(pid,0);throw new Error('Weft 进程仍在运行');}catch(e){if(e.code!=='ESRCH')throw e;}
  }
}
const collection = async (folder,pattern) => {
  const names = await readdir(join(root,folder),{withFileTypes:true});
  const selected = names.filter(n=>pattern.test(n.name));
  if(selected.some(n=>!n.isFile()))throw new Error('数据文件不得是符号链接');
  return Promise.all(selected.sort((a,b)=>a.name.localeCompare(b.name)).map(async n=>{
    const rel=folder+'/'+n.name, bytes=await readFile(join(root,rel));
    const doc=JSON.parse(bytes);
    if((doc.project?.id||doc.id)!==n.name.slice(0,-5))throw new Error('文件名与记录编号不一致');
    return {rel,bytes,doc};
  }));
};
const load = async () => ({
  projects:await collection('projects',/^p_[a-f0-9]{8}\.json$/),
  ideas:await collection('ideas',/^i_[a-f0-9]{8}\.json$/),
});
async function makeBackup(rows, dir){
  if(nested(root,dir)||nested(dir,root)||nested(app,dir))throw new Error('备份目录必须独立于仓库和迁移目录');
  const parent=dirname(dir);
  await mkdir(parent,{mode:0o700,recursive:true});
  const canonical=join(await realpath(parent),dir.slice(parent.length+1));
  if(nested(root,canonical)||nested(canonical,root)||nested(app,canonical))throw new Error('备份路径无效');
  await mkdir(dir,{mode:0o700});
  const files=[];
  for(const {rel,bytes} of rows){
    await atomic(join(dir,'data/v2',rel),bytes);
    files.push({path:'data/v2/'+rel,sha256:sha(bytes),size:bytes.length});
  }
  for(const rel of ['settings.json']){
    const source=join(root,rel);
    if(!await exists(source))continue;
    if(!(await lstat(source)).isFile())throw new Error('设置必须是普通文件');
    const dest=join(dir,'data/v2',rel);
    await mkdir(dirname(dest),{mode:0o700,recursive:true});
    await copyFile(source,dest);await chmod(dest,0o600);
    const bytes=await readFile(dest);
    files.push({path:'data/v2/'+rel,sha256:sha(bytes),size:bytes.length});
  }
  await atomic(join(dir,'manifest.json'),{createdAt:new Date().toISOString(),files});
  return files;
}
async function readBackup(dir){
  const manifest=await read(join(dir,'manifest.json'));
  if(!Array.isArray(manifest.files))throw new Error('缺少备份清单');
  const items=[];
  for(const entry of manifest.files){
    const match=/^data\/v2\/(projects\/p_[a-f0-9]{8}\.json|ideas\/i_[a-f0-9]{8}\.json|settings\.json)$/.exec(entry.path);
    if(!match)continue;
    const file=join(dir,entry.path);
    if(!nested(await realpath(dir),await realpath(file))||!(await lstat(file)).isFile())throw new Error('备份文件必须位于备份目录内');
    const bytes=await readFile(file);
    if(sha(bytes)!==entry.sha256||bytes.length!==entry.size)throw new Error('备份完整性校验失败');
    items.push({rel:match[1],bytes});
  }
  if(new Set(items.map(x=>x.rel)).size!==items.length)throw new Error('备份清单含重复记录');
  return items;
}

const existing = await read(mark).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
if(args.includes('--rollback')){
  await validateWrite();
  const backup=opt('--rollback');
  if(!backup||!existing||resolve(backup)!==resolve(existing.backupDir))throw new Error('回滚必须匹配迁移清单内的备份');
  const rows=await readBackup(backup);
  for(const [rel,digest] of Object.entries(existing.sourceHashes)){
    if(!rows.some(r=>r.rel===rel&&sha(r.bytes)===digest))throw new Error('备份缺少原始记录');
  }
  const at=new Date().toISOString().replace(/[:.]/g,'-');
  const rescue=join(dirname(resolve(backup)),'pre-rollback-'+at);
  const before=await load();
  await makeBackup([...before.projects,...before.ideas],rescue);
  const paths=new Set(rows.map(r=>r.rel));
  for(const {rel,bytes} of rows)await atomic(join(root,rel),bytes);
  for(const {rel} of [...before.projects,...before.ideas])if(!paths.has(rel))await rm(join(root,rel));
  await rename(join(root,'agent'),join(rescue,'agent'));
  for(const {rel,bytes} of rows)if(sha(await readFile(join(root,rel)))!==sha(bytes))throw new Error('回滚写入校验失败');
  console.log(JSON.stringify({status:'rolled_back',restored:rows.length,retained:rescue}));
  process.exit(0);
}

async function verify(marker){
  if(marker.version!==1)throw new Error('迁移标记版本无效');
  const sources=await readBackup(marker.backupDir);
  for(const [rel,digest] of Object.entries(marker.sourceHashes)){
    if(!sources.some(s=>s.rel===rel&&sha(s.bytes)===digest))throw new Error('备份与迁移来源不一致');
  }
  const {projects,ideas}=await load();
  if(projects.length!==marker.counts.projects||ideas.length!==marker.counts.ideas)throw new Error('项目或想法计数已变化');
  const ideasById=new Map(ideas.map(i=>[i.doc.id,i]));
  for(const result of [...marker.results,...marker.ideaResults]){
    const thread=await read(join(root,'agent','threads',result.threadId+'.json'));
    const events=(await readFile(join(root,'agent','events',result.threadId+'.jsonl'),'utf8')).trim().split('\n').map(JSON.parse);
    if(thread.id!==result.threadId||thread.lastSeq!==events.length||events.length!==result.seedEvents||
      events.some((e,i)=>e.seq!==i+1)||events[0]?.type!=='thread.created')throw new Error('会话种子完整性校验失败');
    if(result.projectId){
      const target=projects.find(p=>p.doc.project.id===result.projectId);
      const source=sources.find(s=>s.rel===target?.rel);
      if(!source||!verifyProject(JSON.parse(source.bytes),target.doc,result,marker.at))throw new Error('项目迁移校验失败：'+result.projectId);
    } else {
      const idea=ideasById.get(result.ideaId);
      if(!idea||sha(idea.bytes)!==marker.sourceHashes[idea.rel]||thread.projectId!==(idea.doc.projectId||null))throw new Error('想法关联校验失败');
    }
  }
  const settings=sources.find(s=>s.rel==='settings.json');
  if(settings&&sha(await readFile(join(root,settings.rel)))!==sha(settings.bytes))throw new Error('设置在迁移期间发生变化');
}

if(existing?.status==='complete'){
  if(args.includes('--verify'))await verify(existing);
  console.log(JSON.stringify({status:'already_migrated',...existing.counts}));
  process.exit(0);
}
if(!args.includes('--apply')&&args.includes('--verify'))throw new Error('未找到完整迁移记录');
const {projects,ideas}=await load();
const at=existing?.at||new Date().toISOString();
const rows=[...projects,...ideas];
const built=projects.map(p=>({...p,...migrateProject(p.doc,at)}));
const taken=new Set(built.map(x=>seedId(x.doc.project.id)));
const projectSeeds=built.map(x=>({...seedThread(x.doc,'project',at,{migrated:true}),row:x}));
const ideaSeeds=ideas.map(x=>{
  let id=seedId(x.doc.id);
  while(taken.has(id))id=alternateThreadId(id);
  taken.add(id);
  return {...seedThread(x.doc,'idea',at,{migrated:true,id}),row:x};
});
const seeds=[...projectSeeds,...ideaSeeds];
const counts={projects:projects.length,ideas:ideas.length,threads:seeds.length,projectThreads:projectSeeds.length,ideaThreads:ideaSeeds.length};
const report={...counts,baselines:built.filter(b=>b.doc.baseline).length,scaffoldFixed:built.filter(b=>b.scaffoldFixed).length};
if(!args.includes('--apply')){
  console.log(JSON.stringify({status:'dry_run',...report,details:built.map(p=>({id:p.doc.project.id,versions:p.doc.artifactVersions&&Object.fromEntries(Object.entries(p.doc.artifactVersions).map(([k,v])=>[k,[v.rev,v.confirmedRev??null]])),counts:projectCounts(p.doc)}))}));
  process.exit(0);
}
await validateWrite();
if(existing)throw new Error('上次迁移未完成，请先用对应备份回滚');
if(await exists(join(root,'agent','threads')))throw new Error('发现已有会话数据，请先核对迁移状态');
const lock=join(root,'.agent-migration-lock');
await mkdir(lock,{mode:0o700});
try{
  const files=await makeBackup(rows,output);
  const marker={version:1,status:'applying',at,backupDir:output,counts,
    sourceHashes:Object.fromEntries(files.map(x=>[x.path.slice('data/v2/'.length),x.sha256])),
    results:projectSeeds.map(({thread,events,row})=>({projectId:row.doc.project.id,threadId:thread.id,baseline:Boolean(row.doc.baseline),
      baselineRevs:row.doc.baseline?.revs||null,scaffoldFixed:row.scaffoldFixed,seedEvents:events.length,ok:true})),
    ideaResults:ideaSeeds.map(({thread,events,row})=>({ideaId:row.doc.id,threadId:thread.id,seedEvents:events.length,ok:true})),
  };
  await atomic(mark,marker);
  for(const {thread,events} of seeds){
    await atomic(join(root,'agent','events',thread.id+'.jsonl'),events.map(e=>JSON.stringify(e)+'\n').join(''));
    await atomic(join(root,'agent','threads',thread.id+'.json'),thread);
  }
  for(const p of built)await atomic(join(root,p.rel),p.doc);
  await verify(marker);
  await atomic(mark,{...marker,status:'complete'});
  console.log(JSON.stringify({status:'verified',...report,backupDir:output}));
} finally {await rm(lock,{recursive:true,force:true});}
