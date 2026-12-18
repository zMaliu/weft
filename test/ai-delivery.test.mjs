import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdtemp,rm,writeFile} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import {githubSessionCookie} from '../src/v2/auth.mjs';

test('AI 返修保留失败的检查命令并记录最终 PR 提交',{skip:process.env.DOCKER_TEST!=='1'},async()=>{
  await exerciseDelivery();
});

test('AI 交付中撤销成员授权，留下已创建的分支记录并停止后续 GitHub 写入',async()=>{
  await exerciseDelivery({revoke:true});
});

async function exerciseDelivery({revoke=false}={}){
  const root=await mkdtemp(join(tmpdir(),'weft-ai-delivery-'));
  let app,attempts=0,branch,sha,revokeGrant;
  const writes=[];
  const owner={id:7,login:'fixture',name:'负责人'};
  const member={id:8,login:'collaborator',name:'开发成员'};
  const candidateSha='a'.repeat(40);
  const mock=createServer(async(req,res)=>{
    try{
      let raw='';
      for await(const chunk of req)raw+=chunk;
      const body=raw?JSON.parse(raw):null;
      const url=new URL(req.url,'http://127.0.0.1');
      const p=url.pathname.replace(/^\/repos\/fixture\/project/,'');
      let reply;
      if(req.method!=='GET'&&p!=='/chat/completions')writes.push(p);
      if(p==='/chat/completions'){
        attempts++;
        if(attempts===2)assert.match(JSON.stringify(body.messages),/上次隔离检查失败/);
        reply={choices:[{message:{content:JSON.stringify({implementation:{summary:'更新合成示例状态',notes:'',
          testCommand:!revoke&&attempts===1?'npm test':'',files:[{path:'value.mjs',content:'export const ready = '+(attempts===2)+';\n'}]}})}}]};
      }else if(p==='/git/trees/'+sha)reply={tree:['package.json','value.mjs','check.mjs'].map(path=>({path,type:'blob'}))};
      else if(p.startsWith('/git/ref/heads/'))reply={object:{sha}};
      else if(p==='/git/commits/'+sha){
        if(revoke)await revokeGrant();
        reply={tree:{sha:'oldtree'}};
      }
      else if(p==='/git/refs'){
        assert.equal(body.sha,sha);
        branch=body.ref.replace('refs/heads/','');
        reply={ref:body.ref};
      }else if(p==='/git/trees'){
        assert.match(body.tree[0].content,/true/);
        reply={sha:'newtree'};
      }else if(p==='/git/commits')reply={sha:candidateSha};
      else if(p.startsWith('/git/refs/heads/')){
        assert.equal(body.sha,candidateSha);
        assert.equal(body.force,false);
        reply={object:{sha:candidateSha}};
      }else if(p==='/pulls'){
        assert.equal(body.head,branch);
        assert.equal(body.base,'main');
        reply={number:42,html_url:'https://github.com/fixture/project/pull/42',state:'open'};
      }else throw new Error('未预期的模拟路径 '+p);
      res.writeHead(200,{'Content-Type':'application/json'});
      res.end(JSON.stringify(reply));
    }catch(e){res.writeHead(500,{'Content-Type':'application/json'});res.end(JSON.stringify({message:e.message}));}
  });
  mock.listen(0,'127.0.0.1');
  await once(mock,'listening');
  const mockUrl='http://127.0.0.1:'+mock.address().port;
  const githubBase='http://127.0.0.1:1';
  const original=globalThis.fetch;
  globalThis.fetch=(url,opts)=>String(url).startsWith(githubBase+'/repos/')?original(mockUrl+String(url).slice(githubBase.length),opts):original(url,opts);
  const settings={GITHUB_API_BASE:githubBase,GITHUB_TOKEN:'fixture-token',DEEPSEEK_BASE:mockUrl,DEEPSEEK_API_KEY:'fixture-key',PORT:'0',
    ...(revoke?{LOOM_GITHUB_OAUTH_CLIENT_ID:'local-client',LOOM_GITHUB_OAUTH_CLIENT_SECRET:'local-secret',LOOM_GITHUB_ADMIN_LOGIN:owner.login}:{})};
  const prior=Object.fromEntries(Object.keys(settings).map(key=>[key,process.env[key]]));
  Object.assign(process.env,settings);
  try{
    const {startServer}=await import('../server/index.mjs');
    const {createProject,updateProject,readProject}=await import('../src/v2/store.mjs');
    const {project}=await createProject({idea:'确认 AI 返修后执行原始检查命令',actor:owner});
    const id=project.id;
    await updateProject(id,d=>{
      d.team.members.push({...member,githubId:member.id,editTasks:['M1']});
      d.github={owner:'fixture',repo:'project',defaultBranch:'main'};
      d.clarify={...d.clarify,status:'confirmed',summary:{goal:'验证合成项目状态',users:'开发成员',inScope:['显示状态']}};
      d.framework={...d.framework,status:'confirmed',modules:[{id:'M1',name:'状态'}],
        interfaces:[{id:'I1',module:'M1',name:'查询状态',method:'GET',path:'/state'}],
        tasks:[{id:'T1',module:'M1',title:'显示就绪',acceptance:['状态为就绪']}]};
      d.architecture={...d.architecture,status:'confirmed',folders:[{path:'src',purpose:'源码'}]};
      d.project.step='progress';
      d.workspace={enabled:true,branch:'main'};
    });
    revokeGrant=()=>updateProject(id,d=>{d.team.members.find(m=>m.githubId===member.id).editTasks=[];});
    const git=(...args)=>execFileSync('git',args,{cwd:root,stdio:['ignore','pipe','pipe'],encoding:'utf8'}).trim();
    git('init','--initial-branch=main');
    await writeFile(join(root,'package.json'),JSON.stringify({name:'fixture',scripts:{test:'node check.mjs'}}));
    await writeFile(join(root,'check.mjs'),"import assert from 'node:assert/strict';import {ready} from './value.mjs';assert.equal(ready,true);\n");
    await writeFile(join(root,'value.mjs'),'export const ready = false;\n');
    git('add','.');
    git('-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','-m','Fixture');
    sha=git('rev-parse','HEAD');
    git('clone','--no-local',root,join(process.env.LOOM_WORKSPACE_DIR,id));
    app=startServer();
    await once(app,'listening');
    const base='http://127.0.0.1:'+app.address().port;
    const request=(path,who,body)=>fetch(base+path,{method:body?'POST':'GET',headers:{'Content-Type':'application/json',
      ...(revoke?{cookie:githubSessionCookie({headers:{},socket:{}},who).split(';')[0]}:{})},...(body?{body:JSON.stringify(body)}:{})});
    const response=await request('/api/v2/project/ai-task',member,{project:id,task:'T1',instruction:'显示就绪'});
    assert.equal(response.status,202);
    const started=(await response.json()).job;
    let job=started;
    for(let i=0;i<120&&job.status==='running';i++){
      await new Promise(r=>setTimeout(r,150));
      job=(await request('/api/ai/jobs/'+started.id,member).then(r=>r.json())).job;
    }
    if(revoke){
      assert.equal(job.status,'error');
      assert.match(job.error.message,/尚未授权/);
      assert.deepEqual(writes,['/git/refs']);
      const {jobs}=await request('/api/v2/project/delivery-jobs?task=T1&project='+id,owner).then(r=>r.json());
      assert.equal(jobs[0].status,'error');
      assert.equal(jobs[0].stage,'branch_created');
      assert.equal(jobs[0].branch,branch);
      assert.ok(!(await readProject(id)).framework.tasks[0].pull);
      return;
    }
    assert.equal(job.status,'done',job.error?.message);
    assert.equal(job.result.attempts,2);
    assert.equal(job.result.testCommand,'npm test');
    const doc=await readProject(id);
    assert.equal(doc.framework.tasks[0].pull.number,42);
    const {checks}=await fetch(base+'/api/v2/project/checks?project='+id).then(r=>r.json());
    assert.equal(doc.checks,undefined);
    assert.equal(doc.github.pulls[0].number,42);
    assert.deepEqual(checks.map(({status,commit})=>({status,commit})),[
      {status:'passed',commit:candidateSha},{status:'failed',commit:undefined},
    ]);
    const {jobs}=await fetch(base+'/api/v2/project/delivery-jobs?task=T1&project='+id).then(r=>r.json());
    assert.deepEqual(jobs.map(({status,stage,pr,commit})=>({status,stage,pr,commit})),[
      {status:'done',stage:'saved',pr:42,commit:candidateSha},
    ]);
  }finally{
    if(app){app.closeAllConnections();await new Promise(r=>app.close(r));}
    mock.closeAllConnections();await new Promise(r=>mock.close(r));
    await rm(root,{recursive:true,force:true});
    globalThis.fetch=original;
    for(const [key,value] of Object.entries(prior))if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
}
