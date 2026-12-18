import {readFile,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {atomic} from './history.mjs';
import {safeText} from './redact.mjs';

const checkId=/^ck_[a-f0-9]{8}$/;
const projectId=/^[a-z0-9][a-z0-9_-]{0,63}$/i;
const maxRecords=100;
const maxLogBytes=2*1024*1024;
export function outputTail(value,maxBytes){
  const bytes=Buffer.from(value,'utf8');
  if(bytes.length<=maxBytes)return value;
  let start=bytes.length-maxBytes;
  while((bytes[start]&0xc0)===0x80)start++;
  return bytes.subarray(start).toString('utf8');
}
function paths(root,project,id){
  if(!projectId.test(project)||id!==undefined&&!checkId.test(id))throw new TypeError('检查记录标识无效');
  return {
    index:join(root,'checks',project,'index.json'),
    record:id&&join(root,'checks',id+'.json'),
    log:id&&join(root,'logs','check-'+id+'.log'),
  };
}
const missing=e=>{if(e.code==='ENOENT')return null;throw e;};
const loadJson=path=>readFile(path,'utf8').then(JSON.parse).catch(missing);
const time=row=>Date.parse(row.finishedAt||row.at)||0;
const previewToken=/(\/(?:p|api\/v2\/project\/workspace\/preview)\/[\w-]+\/)[A-Za-z0-9_-]{40,50}(?=\W|$)/g;
const credentialsInUrl=/(https?:\/\/)[^\s/@]+:[^\s/@]+@/gi;
const credentialsInHeaders=/\b(?:authorization|(?:set-)?cookie)\s*:\s*[^\r\n]*/gi;
export const redactCheckOutput=value=>safeText(String(value??'').replace(previewToken,'$1[已隐藏]')
  .replace(credentialsInUrl,'$1[已隐藏]@').replace(credentialsInHeaders,'[已隐藏]'),Infinity);

export function checkSummary({id,kind,command,exitCode,status,durationMs,taskId,branch,commit,at,phase,reason,pr,hasLog}){
  return {id,kind,command,exitCode,status,durationMs,taskId,branch,commit,at,phase,reason,pr,hasLog};
}

// Called under the project's write lock. Project JSON remains unchanged.
export async function writeCheckEvidence(root,doc,check,{taskId,pr,agentCall}={}){
  const project=doc.project.id;
  const path=paths(root,project,check.id);
  const ids=(await loadJson(path.index)||[]).filter(id=>checkId.test(id)&&id!==check.id);
  const source=redactCheckOutput(check.log||'');
  const log=outputTail(source,maxLogBytes);
  const row={...check,projectId:project,repo:doc.github?.fullName,taskId,pr,
    ...(agentCall?.runId?{runId:agentCall.runId,threadId:agentCall.threadId,callId:agentCall.callId}:{}),hasLog:!!log};
  delete row.log;
  if(row.outputTail)row.outputTail=outputTail(redactCheckOutput(row.outputTail),32768);
  if(Buffer.byteLength(source)>maxLogBytes)row.truncated=true;
  try{
    if(log)await atomic(path.log,log);
    await atomic(path.record,row);
    await atomic(path.index,[row.id,...ids].slice(0,maxRecords));
  }catch(e){
    await Promise.allSettled([rm(path.record,{force:true}),rm(path.log,{force:true})]);
    throw e;
  }
  await Promise.allSettled(ids.slice(maxRecords-1).flatMap(id=>{
    const expired=paths(root,project,id);
    return [rm(expired.record,{force:true}),rm(expired.log,{force:true})];
  }));
  return row;
}

export async function projectChecks(root,doc,{branch,taskId,commit,limit=maxRecords}={}){
  const project=doc.project.id;
  const ids=await loadJson(paths(root,project).index)||[];
  const recent=(await Promise.all(ids.filter(id=>checkId.test(id)).slice(0,maxRecords)
    .map(id=>loadJson(paths(root,project,id).record)))).filter(row=>row?.projectId===project);
  const legacy=Array.isArray(doc.checks)?doc.checks:[];
  const seen=new Set();
  return [...recent,...legacy.filter(row=>row&&typeof row==='object')]
    .filter(row=>!seen.has(row.id)&&(seen.add(row.id),true))
    .filter(row=>(!row.repo||row.repo===doc.github?.fullName)&&(!branch||row.branch===branch)&&
      (!taskId||row.taskId===taskId)&&(!commit||row.commit===commit))
    .sort((a,b)=>time(b)-time(a)).slice(0,limit).map(row=>({
      ...row,
      ...(row.command?{command:redactCheckOutput(row.command)}:{}),
      ...(row.outputTail?{outputTail:outputTail(redactCheckOutput(row.outputTail),32768)}:{}),
    }));
}

export async function checkLog(root,doc,id){
  if(!checkId.test(id))return null;
  const path=paths(root,doc.project.id,id);
  const row=await loadJson(path.record);
  if(row?.projectId!==doc.project.id||!row.hasLog||row.repo!==doc.github?.fullName)return null;
  return readFile(path.log,'utf8').catch(missing);
}
