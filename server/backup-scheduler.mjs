import {createHash,randomUUID} from 'node:crypto';
import {lstat,mkdir,readFile,readdir,realpath,rename,rm,writeFile} from 'node:fs/promises';
import {dirname,isAbsolute,join,relative,resolve,sep} from 'node:path';
import {homedir} from 'node:os';
import {fileURLToPath} from 'node:url';
import {AGENT_DIR,IDEA_DIR,V2_DIR} from '../src/v2/store.mjs';

const app=resolve(dirname(fileURLToPath(import.meta.url)),'..');
const hour=3600000, day=24*hour;
const prefix='weft-data-';
const backupName=/^weft-data-(\d{4}-\d{2}-\d{2})$/;
const inside=(root,file)=>root===file||file.startsWith(root+sep);
const sha=bytes=>createHash('sha256').update(bytes).digest('hex');
const privateDir=async path=>{
  const info=await lstat(path);
  return info.isDirectory()&&!info.isSymbolicLink()&&(info.mode&0o077)===0;
};
const roots=()=>[['projects',V2_DIR],['ideas',IDEA_DIR],['agent',AGENT_DIR]];
const agentLocations=new Set(['threads','runs','messages','pending','events','history','backups','jobs','checks','logs','usage']);

async function inventory(locations){
  const files=[];
  async function walk(label,root,path){
    const entries=await readdir(path,{withFileTypes:true}).catch(e=>{if(e.code==='ENOENT')return [];throw e;});
    for(const entry of entries){
      if(entry.isSymbolicLink()||entry.name.startsWith('.'))continue;
      const file=join(path,entry.name), rel=relative(root,file);
      if(entry.isDirectory()&&label==='agent'&&agentLocations.has(rel.split(sep)[0]))await walk(label,root,file);
      if(!entry.isFile()||!/^[-_a-z0-9.]+\.(?:json|jsonl)$/i.test(entry.name))continue;
      if(label==='agent'&&!agentLocations.has(rel.split(sep)[0])&&rel!=='migration.json')continue;
      const info=await lstat(file);
      if(!info.isFile())throw new Error('备份源在读取期间发生变化');
      files.push({source:file,path:'data/v2/'+label+'/'+rel.split(sep).join('/'),
        fingerprint:[info.ino,info.size,info.mtimeMs,info.ctimeMs].join(':')});
    }
  }
  for(const [label,source] of locations){
    const info=await lstat(source).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
    if(!info)continue;
    if(!info.isDirectory()||info.isSymbolicLink())throw new Error('备份源必须为普通目录');
    await walk(label,source,source);
  }
  return files.sort((a,b)=>a.path.localeCompare(b.path));
}

async function prepareDirectory(directory,locations){
  if(!isAbsolute(directory))throw new Error('自动备份目录必须使用绝对路径');
  const destination=resolve(directory);
  const protectedRoots=await Promise.all([app,...locations.map(([,path])=>resolve(path))].map(path=>realpath(path).catch(()=>path)));
  if(protectedRoots.some(root=>inside(root,destination)||inside(destination,root)))throw new Error('自动备份目录必须独立于应用和数据目录');
  await mkdir(destination,{recursive:true,mode:0o700});
  const actual=await realpath(destination);
  if(actual!==destination||!await privateDir(destination))throw new Error('自动备份目录必须为权限 0700 的普通目录');
  return destination;
}

export async function createDataBackup(directory,{locations=roots(),now=new Date(),keep=14}={}){
  const destination=await prepareDirectory(directory,locations);
  const stamp=now.toISOString().slice(0,10);
  const result=join(destination,prefix+stamp);
  const existing=await lstat(result).catch(e=>{if(e.code==='ENOENT')return null;throw e;});
  if(existing){
    if(!await privateDir(result))throw new Error('备份目录已存在但权限不正确');
    const manifest=JSON.parse(await readFile(join(result,'manifest.json'),'utf8'));
    if(manifest.kind!=='weft-data' || manifest.date!==stamp)throw new Error('已有备份缺少有效清单');
    return {date:stamp,createdAt:manifest.createdAt,files:manifest.files.length};
  }
  const stage=join(destination,'.pending-'+randomUUID());
  await mkdir(stage,{mode:0o700});
  try{
    const before=await inventory(locations);
    const files=[];
    for(const row of before){
      const bytes=await readFile(row.source);
      if(row.path.endsWith('.json'))JSON.parse(bytes.toString('utf8'));
      const target=join(stage,row.path);
      await mkdir(dirname(target),{recursive:true,mode:0o700});
      await writeFile(target,bytes,{mode:0o600});
      files.push({path:row.path,size:bytes.length,sha256:sha(bytes)});
    }
    if(JSON.stringify(before)!==JSON.stringify(await inventory(locations)))throw new Error('备份时有数据更新，将在下次重新尝试');
    const createdAt=now.toISOString();
    await writeFile(join(stage,'manifest.json'),JSON.stringify({kind:'weft-data',date:stamp,createdAt,files},null,2)+'\n',{mode:0o600});
    await rename(stage,result);
    for(const name of await readdir(destination)){
      const date=backupName.exec(name)?.[1];
      if(!date||Date.parse(date)>=Date.parse(stamp)-(keep-1)*day)continue;
      const target=join(destination,name);
      if(target===result||!await privateDir(target))continue;
      const manifest=await readFile(join(target,'manifest.json'),'utf8').then(JSON.parse).catch(()=>null);
      if(manifest?.kind==='weft-data'&&manifest.date===date)await rm(target,{recursive:true});
    }
    return {date:stamp,createdAt,files:files.length};
  }finally{
    await rm(stage,{recursive:true,force:true});
  }
}

const disabled=()=>process.env.NODE_ENV==='test'||process.env.LOOM_AUTO_BACKUP==='0';
let timer,running=false;
let status={result:null,lastAttemptAt:null};
export function backupStatus(){
  return {enabled:!disabled(),retentionDays:14,running,...status};
}
export function startBackupScheduler(){
  if(disabled()||timer)return;
  const dir=process.env.LOOM_AUTO_BACKUP_DIR||join(homedir(),'.weft','backups');
  async function check(){
    const now=new Date();
    if(running||status.result?.date===now.toISOString().slice(0,10))return;
    running=true;
    status.lastAttemptAt=now.toISOString();
    try{status={...status,result:await createDataBackup(dir,{now}),error:false};}
    catch{status={...status,error:true};console.error('[weft] 自动备份未完成，将在稍后重试');}
    finally{running=false;}
  }
  timer=setInterval(check,15*60*1000);
  timer.unref();
  setTimeout(check,8000).unref();
}
