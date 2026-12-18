import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {cp,lstat,mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {randomBytes} from 'node:crypto';
import {outputTail,redactCheckOutput} from './check-evidence.mjs';
import {isSensitivePreviewPath} from './preview.mjs';
import {createWorkspaceBranchSnapshot} from './workspace.mjs';
import {githubError} from './github.mjs';

const exec=promisify(execFile);
const IGNORED=new Set(['.git','node_modules','.npmrc','.yarnrc.yml','.ssh','.netrc','dist','build','coverage']);
export async function checkBranch(id,{branch,commit,command,timeoutMs,maxOutputBytes,installOnly=false,signal,pr,repo}){
  signal?.throwIfAborted();
  const source=await createWorkspaceBranchSnapshot(id,branch,{pr,repo});
  try{
    signal?.throwIfAborted();
    if(commit&&source.sha!==commit)throw githubError(409,'分支提交已变化');
    return await runSnapshot(source.path,{branch,commit:source.sha,command,timeoutMs,maxOutputBytes,installOnly,signal});
  }finally{await source.cleanup();}
}
export async function runSnapshot(source,{branch,commit,command,timeoutMs,maxOutputBytes=32768,installOnly=false,signal,invoke=exec}){
  if(!installOnly&&!validCheckCommand(command))throw githubError(422,'请输入不含凭据的检查命令，最多 500 字符');
  const docker=process.env.LOOM_DOCKER_BIN||'docker';
  const opts={maxBuffer:1024*1024,timeout:15000,signal};
  try{await invoke(docker,['info','--format','{{.ServerVersion}}'],opts);}
  catch{signal?.throwIfAborted();throw githubError(503,'Docker 不可用，检查未执行');}
  const dir=await mkdtemp(join(tmpdir(),'weft-check-'));
  const root=join(dir,'workspace');
  const id='ck_'+randomBytes(4).toString('hex');
  const image=process.env.LOOM_CHECK_IMAGE||process.env.LOOM_PREVIEW_IMAGE||'node:22-alpine';
  const started=Date.now();
  const logs=[];
  let exceeded=false;
  let bytes=0,files=0;
  async function run(phase,network,args,timeout){
    const name='weft-'+id+'-'+phase;
    try{
      const result=await invoke(docker,['run','--rm','--name',name,'--pull','never','--network',network,'--memory','512m','--cpus','1','--pids-limit','128',
        '--cap-drop','ALL','--security-opt','no-new-privileges','--user','node','--read-only',
        '--tmpfs','/tmp:rw,noexec,nosuid,size=128m','--env','HOME=/tmp','--env','npm_config_cache=/tmp/npm',
        '--mount','type=bind,src='+root+',dst=/workspace','--workdir','/workspace',image,...args],
        {...opts,timeout});
      logs.push(redactCheckOutput([result?.stdout,result?.stderr].filter(Boolean).join('\n')));
      return {status:'passed',exitCode:0,phase};
    }catch(e){
      if(signal?.aborted)throw signal.reason;
      const timedOut=e.killed&&e.signal==='SIGTERM';
      const exitCode=Number.isInteger(e.code)?e.code:null;
      exceeded ||= e.code==='ERR_CHILD_PROCESS_STDIO_MAXBUFFER';
      const status=timedOut?'timeout':exitCode===null||[125,126,127].includes(exitCode)?'error':'failed';
      logs.push(redactCheckOutput([e.stdout,e.stderr].filter(Boolean).join('\n')));
      return {status,exitCode,phase,timedOut:!!timedOut};
    }finally{await invoke(docker,['rm','--force',name],{timeout:10000}).catch(()=>{});}
  }
  try{
    await cp(source,root,{recursive:true,filter:async path=>{
      if(path===source)return true;
      const rel=path.slice(source.length+1);
      if(rel.split('/').some(n=>IGNORED.has(n))||isSensitivePreviewPath(rel))return false;
      const st=await lstat(path);
      if(st.isSymbolicLink()||(!st.isDirectory()&&!st.isFile()))return false;
      bytes+=st.isFile()?st.size:0;files++;
      if(bytes>200*1024*1024||files>12000)throw githubError(413,'工作区超出检查上限');
      return true;
    }});
    await invoke('chmod',['-R','a+rwX',root],opts);
    const pkg=await readFile(join(root,'package.json'),'utf8').catch(e=>{if(e.code==='ENOENT')return '';throw e;});
    let result;
    if(pkg){
      const metadata=JSON.parse(pkg);
      const external=Object.keys({...metadata.dependencies,...metadata.devDependencies,...metadata.optionalDependencies,...metadata.peerDependencies}).length>0;
      if(!external&&!installOnly)result={status:'passed',phase:'install',exitCode:0,outputTail:''};
      else {
        const lock=await lstat(join(root,'package-lock.json')).catch(()=>null);
        const install=lock?'ci':'install';
        result=await run('install','bridge',['npm',install,'--ignore-scripts','--no-audit','--no-fund'],Math.min(timeoutMs||120000,180000));
        if(installOnly)command='npm '+install+' --ignore-scripts --no-audit --no-fund';
      }
    }
    if(!installOnly&&(!result||result.status==='passed'))result=await run('check','none',['sh','-lc',command],Math.min(timeoutMs||120000,300000));
    if(!result)throw githubError(422,'当前依赖安装仅支持带 package.json 的 Node.js 项目');
    const log=logs.filter(Boolean).join('\n');
    const logBytes=Buffer.byteLength(log);
    const maxBytes=Math.min(32768,Math.max(1024,Math.trunc(maxOutputBytes)||32768));
    const at=new Date().toISOString();
    const check={id,kind:installOnly?'install':'check',command,branch,commit,
      at,finishedAt:at,startedAt:new Date(started).toISOString(),durationMs:Date.now()-started,...result,
      outputTail:outputTail(log,maxBytes),truncated:exceeded||logBytes>maxBytes};
    Object.defineProperty(check,'log',{value:outputTail(log,2*1024*1024)});
    return check;
  }finally{await rm(dir,{recursive:true,force:true});}
}

export function validCheckCommand(command){
  return typeof command==='string'&&!!command.trim()&&command.length<=500&&!command.includes('\0')&&redactCheckOutput(command)===command;
}
