import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,mkdir,readdir,readFile,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {setTimeout as delay} from 'node:timers/promises';

test('PR 检查使用真实 PR ref，持续校验提交、检查日志权限与合并条件',async t=>{
  const dir=await mkdtemp(join(tmpdir(),'weft-check-pr-test-'));
  const repo='owner/project', remote=join(dir,'remote'), docker=join(dir,'fake-docker');
  const owner={id:1,login:'owner'},member={id:2,login:'collaborator'},stranger={id:3,login:'stranger'};
  const dockerEnabled=process.env.DOCKER_TEST==='1';
  const actualDocker=process.env.LOOM_DOCKER_BIN||'docker';
  const fixtureToken='fixture-redaction-case';
  const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
  await mkdir(remote);
  git(remote,'init','--initial-branch=main');
  await writeFile(join(remote,'package.json'),'{"scripts":{"start":"node app.mjs"}}');
  await writeFile(join(remote,'app.mjs'),"import {createServer} from 'node:http';import {readFileSync} from 'node:fs';const label=readFileSync('fixture.txt');createServer((_,res)=>res.end(label)).listen(Number(process.env.PORT),process.env.HOST);");
  async function revision(label){
    await writeFile(join(remote,'fixture.txt'),label);
    git(remote,'add','.');
    git(remote,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m',label);
    return git(remote,'rev-parse','HEAD');
  }
  const baseSha=await revision('base branch');
  git(remote,'branch','feature');
  const headSha=await revision('PR snapshot');
  git(remote,'update-ref','refs/pull/7/head',headSha);
  const newer=await revision('updated PR');
  let shownHead=headSha,prState='open',mergeCalls=0;
  const requests=[];
  const mock=createServer(async(req,res)=>{
    const path=new URL(req.url,'http://127.0.0.1').pathname;
    const reply=data=>{res.setHeader('Content-Type','application/json');res.end(JSON.stringify(data));};
    if(path==='/repos/'+repo+'/pulls/7')return reply({number:7,state:prState,head:{ref:'feature',sha:shownHead},base:{ref:'main',sha:baseSha}});
    if(path==='/repos/'+repo+'/git/ref/heads/feature')return reply({object:{sha:baseSha}});
    if(path.endsWith('/check-runs'))return reply({total_count:1,check_runs:[{name:'GitHub CI',status:'completed',conclusion:'success'}]});
    if(path.endsWith('/status'))return reply({total_count:0,statuses:[]});
    if(path.endsWith('/merge')){mergeCalls++;return reply({merged:true,sha:newer});}
    if(path==='/chat/completions'){
      for await(const _ of req){ /* consume the model request */ }
      res.setHeader('Content-Type','text/event-stream');
      const next=requests.shift();
      const delta=next?{tool_calls:[{index:0,id:'call_'+next.name,type:'function',function:{name:next.name,
        arguments:JSON.stringify(next.args)}}]}:{content:'已查看检查结果。'};
      return res.end('data: '+JSON.stringify({choices:[{delta,finish_reason:delta.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
    }
    res.writeHead(404);res.end('{}');
  });
  async function listen(server){await once(server.listen(0,'127.0.0.1'),'listening');return 'http://127.0.0.1:'+server.address().port;}
  const origin=await listen(mock);
  const env={PORT:'0',GITHUB_API_BASE:origin,GITHUB_TOKEN:'test-local-git',DEEPSEEK_BASE:origin,DEEPSEEK_API_KEY:'local-model',
    LOOM_DOCKER_BIN:docker,GIT_ALLOW_PROTOCOL:'file',LOOM_GITHUB_OAUTH_CLIENT_ID:'local-app',
    LOOM_GITHUB_OAUTH_CLIENT_SECRET:'local-signature',LOOM_GITHUB_ADMIN_LOGIN:owner.login};
  const previous=Object.fromEntries(Object.keys(env).map(key=>[key,process.env[key]]));
  Object.assign(process.env,env);
  let app;
  let disposePreview;
  const close=async server=>{server.closeAllConnections();await new Promise(r=>server.close(r));};
  t.after(async()=>{
    await disposePreview?.();
    if(app)await close(app);
    await close(mock);
    await rm(dir,{recursive:true,force:true});
    for(const [key,value] of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;
  });
  await writeFile(docker,'#!'+process.execPath+'\n'+`
const a=process.argv.slice(2);
if(a[0]==='run'){
  const root=a[a.indexOf('--mount')+1].split(',')[1].slice(4);
  import('node:fs').then(({readFileSync})=>{
    const label=readFileSync(root+'/fixture.txt','utf8');
    console.log(label);
    console.log('Cookie: sample=' + ${JSON.stringify(fixtureToken)});
    process.exitCode=label==='PR snapshot'&&a.at(-1)==='npm test'?1:0;
  });
}
`,{mode:0o700});
  const {createProject,readProject,updateProject,AGENT_DIR}=await import('../src/v2/store.mjs');
  const {reviewScope}=await import('../src/v2/delivery-review.mjs');
  const {githubSessionCookie}=await import('../src/v2/auth.mjs');
  const {startServer}=await import('../server/index.mjs');
  const {stopWorkspacePreview}=await import('../src/v2/preview.mjs');
  const {project:{id}}=await createProject({idea:'核对 PR 对应的真实快照',actor:owner});
  const {project:{id:another}}=await createProject({idea:'检查跨项目的日志隔离',actor:owner});
  await updateProject(id,d=>{
    d.github={owner:'owner',repo:'project',defaultBranch:'main'};
    d.workspace={enabled:true,branch:'main'};
    d.team.members.push({...member,name:'测试成员',githubId:member.id});
    d.reviews=[{id:'r_fixture',pr:7,branch:'feature',base:'main',commit:headSha,baseCommit:baseSha,verdict:'pass',
      status:'approved',human:{approved:true,note:'负责人核对了检查'}}];
  });
  await updateProject(id,d=>{d.reviews[0].scopeHash=reviewScope(d,7).hash;});
  const checkout=join(process.env.LOOM_WORKSPACE_DIR,id);
  git(dir,'clone','--no-local',remote,checkout);
  git(checkout,'config','url.'+remote+'.insteadOf','https://github.com/'+repo+'.git');
  app=startServer();
  await once(app,'listening');
  const base='http://127.0.0.1:'+app.address().port;
  const request=(actor,path,body)=>fetch(base+path,{method:body?'POST':'GET',signal:AbortSignal.timeout(5000),
    headers:{cookie:githubSessionCookie({headers:{},socket:{}},actor).split(';')[0],'Content-Type':'application/json'},
    ...(body?{body:JSON.stringify(body)}:{})});
  const routes='/api/v2/project';
  const target={project:id,pr:7,commit:headSha,command:'npm test'};
  const previewPath=routes+'/workspace/preview';
  assert.equal((await request(member,previewPath,target)).status,403);
  assert.equal((await request(owner,previewPath,{...target,commit:'short'})).status,422);
  assert.equal((await request(member,routes+'/checks',target)).status,403);
  assert.equal((await request(owner,routes+'/checks',{...target,commit:'short'})).status,422);
  async function until(read){
    for(let i=0;i<400;i++){
      const result=await read();
      if(result)return result;
      await delay(20);
    }
    assert.fail('没有取得持久化检查结果');
  }
  const check=async input=>{
    const response=await request(owner,routes+'/checks',input);
    assert.equal(response.status,202);
    const {job}=await response.json();
    return until(async()=>{
      const {job:live}=await request(owner,'/api/ai/jobs/'+job.id).then(r=>r.json());
      return live.status==='running'?null:live;
    });
  };
  if(dockerEnabled){
    process.env.LOOM_DOCKER_BIN=actualDocker;
    disposePreview=async()=>{
      const bin=process.env.LOOM_DOCKER_BIN;
      process.env.LOOM_DOCKER_BIN=actualDocker;
      try{await stopWorkspacePreview(id);}finally{process.env.LOOM_DOCKER_BIN=bin;}
    };
    const savedPreview=()=>request(owner,previewPath+'?id='+id).then(r=>r.json()).then(data=>data.preview);
    const queued=await request(owner,previewPath,{...target,background:true});
    assert.equal(queued.status,202);
    const {job}=await queued.json();
    assert.equal((await request(member,'/api/ai/jobs/'+job.id)).status,404);
    let done;
    for(let i=0;i<200;i++){
      done=await request(owner,'/api/ai/jobs/'+job.id).then(r=>r.json()).then(data=>data.job);
      if(done.status!=='running')break;
      await delay(150);
    }
    assert.equal(done.status,'done',done.error?.message);
    assert.deepEqual(done.result,{running:true,branch:'feature',pr:7,commit:headSha});
    const {jobs}=await request(owner,routes+'/delivery-jobs?project='+id).then(r=>r.json());
    assert.deepEqual(jobs.map(({kind,stage,pr,commit})=>({kind,stage,pr,commit})),[{kind:'v2:preview',stage:'saved',pr:7,commit:headSha}]);
    const preview=await savedPreview();
    assert.equal(preview.commit,headSha);
    const previewBody=await fetch(base+preview.url).then(r=>r.text());
    assert.equal(previewBody,'PR snapshot');
    git(remote,'update-ref','refs/pull/7/head',newer);
    assert.equal((await request(owner,previewPath,{...target,replace:true})).status,409);
    assert.equal((await savedPreview()).commit,headSha);
    assert.equal(await fetch(base+preview.url).then(r=>r.text()),'PR snapshot');
    git(remote,'update-ref','refs/pull/7/head',headSha);
    await disposePreview();
    process.env.LOOM_DOCKER_BIN=docker;
  }
  const first=await check({...target,branch:'main'});
  assert.equal(first.status,'done',first.error?.message);
  const failed=first.result.check;
  assert.equal(failed.status,'failed');
  assert.equal(failed.commit,headSha);
  assert.equal(failed.branch,'feature');
  assert.equal(failed.pr,7);
  assert.match(failed.outputTail,/PR snapshot/);
  assert.doesNotMatch(failed.outputTail,new RegExp(fixtureToken));
  assert.equal((await readProject(id)).checks,undefined);
  const persisted=JSON.parse(await readFile(join(AGENT_DIR,'checks',failed.id+'.json'),'utf8'));
  assert.equal(persisted.commit,headSha);
  assert.equal(persisted.status,'failed');
  const path=routes+'/checks/'+failed.id+'/log?project=';
  const log=await request(owner,path+id);
  assert.equal(log.status,200);
  assert.match(log.headers.get('content-type'),/^text\/plain/);
  assert.equal(log.headers.get('content-disposition'),'attachment; filename="weft-'+failed.id+'.log"');
  const output=await log.text();
  assert.match(output,/PR snapshot[\s\S]*已隐藏/);
  assert.doesNotMatch(output,new RegExp(fixtureToken));
  assert.equal((await request(member,path+id)).status,403);
  assert.equal((await request(stranger,path+id)).status,403);
  assert.equal((await request(owner,path+another)).status,404);
  assert.equal((await request(stranger,routes+'/checks?project='+id)).status,403);
  const pass=(await check({...target,command:'npm run lint'})).result.check;
  assert.equal(pass.status,'passed');
  const report=await request(member,routes+'/review/checks?id='+id+'&pr=7').then(r=>r.json());
  assert.deepEqual(report.local.map(c=>c.id),[pass.id,failed.id]);
  assert.match(report.assessment.blocked,/Weft 隔离检查未通过/);
  const merge=await request(owner,routes+'/review/merge',{project:id,review:'r_fixture'});
  assert.equal(merge.status,409);
  assert.match((await merge.json()).error,/Weft 隔离检查未通过/);
  assert.equal(mergeCalls,0);
  git(remote,'update-ref','refs/pull/7/head',newer);
  assert.match((await check(target)).error.message,/分支提交已变化/);
  shownHead=newer;
  assert.match((await check(target)).error.message,/PR 已更新/);
  prState='closed';
  assert.match((await check({...target,commit:newer})).error.message,/PR 已更新或关闭/);
  const thread='/api/v2/agent/threads/t_'+id.slice(2);
  async function runTool(name,args,message){
    requests.push({name,args},null);
    const response=await request(owner,thread+'/turns',{message});
    assert.equal(response.status,202);
    const {runId}=await response.json();
    const snapshot=await until(async()=>{
      const result=await request(owner,thread).then(r=>r.json());
      return result.run?.id===runId&&result.run.status==='completed'?result:null;
    });
    const event=snapshot.events.find(e=>e.runId===runId&&e.type==='tool.result'&&e.data.name===name);
    assert.ok(event);
    assert.doesNotMatch(JSON.stringify(snapshot),new RegExp(fixtureToken));
    return {snapshot,event};
  }
  const {snapshot,event}=await runTool('run_checks',{branch:'feature',command:'npm test',commit:baseSha},'对 feature 分支执行 npm test');
  assert.equal(event.data.data.check.status,'passed');
  assert.equal(event.data.data.check.commit,baseSha);
  assert.equal(event.data.data.check.outputTail,undefined);
  assert.doesNotMatch(JSON.stringify(snapshot),new RegExp(fixtureToken));
  const agentCheck=snapshot.checks.find(c=>c.id===event.data.checkId);
  assert.equal(agentCheck.runId,snapshot.run.id);
  assert.equal(agentCheck.threadId,snapshot.thread.id);
  assert.equal(agentCheck.callId,'call_run_checks');
  assert.match((await runTool('run_checks',{pr:7,branch:'feature',command:'npm test'},'检查 PR')).event.data.summary,/完整提交 SHA/);
  assert.match((await runTool('run_checks',{...target,project:undefined},'检查之前的 PR')).event.data.summary,/PR 已更新或关闭/);
  git(remote,'update-ref','refs/pull/7/head',headSha);
  prState='open';shownHead=headSha;
  const pinned=await runTool('run_checks',{pr:7,commit:headSha,command:'npm test'},'只检查选定的 PR 提交');
  assert.equal(pinned.event.data.data.check.pr,7);
  assert.equal(pinned.event.data.data.check.commit,headSha);
  assert.equal(pinned.event.data.data.check.status,'failed');
  assert.match(pinned.snapshot.checks.find(c=>c.id===pinned.event.data.checkId).outputTail,/PR snapshot/);
  assert.equal((await readdir(join(AGENT_DIR,'checks'))).filter(n=>n.endsWith('.json')).length,4);
  assert.match((await runTool('start_preview',{pr:7,commit:newer},'预览不匹配的 PR 提交')).event.data.summary,/PR 已更新或关闭/);
  if(dockerEnabled){
    process.env.LOOM_DOCKER_BIN=actualDocker;
    const preview=await runTool('start_preview',{pr:7,commit:headSha},'预览选定提交');
    assert.deepEqual(preview.event.data.data.preview,{branch:'feature',pr:7,commit:headSha});
    assert.equal(await fetch(base+(await request(owner,previewPath+'?id='+id).then(r=>r.json())).preview.url).then(r=>r.text()),'PR snapshot');
    assert.doesNotMatch(JSON.stringify(preview.event),/\/p\//);
    await disposePreview();
  }
  assert.equal(git(checkout,'for-each-ref','--format=%(refname)','refs/weft/checks'),'');
});
