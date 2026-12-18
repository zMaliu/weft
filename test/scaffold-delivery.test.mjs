import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {execFileSync} from 'node:child_process';
import {createServer} from 'node:http';
import {mkdir,writeFile} from 'node:fs/promises';
import {dirname,join} from 'node:path';

const root=dirname(process.env.LOOM_V2_DATA_DIR);
const git=(cwd,...args)=>execFileSync('git',args,{cwd,encoding:'utf8',stdio:['ignore','pipe','pipe']}).trim();
const owner={id:10,login:'fixture',name:'Fixture'};
const repo='fixture/web-app';
const branch='trunk';
const candidate='a'.repeat(40);
const files=[
  {path:'package.json',content:'{"scripts":{"start":"node src/index.mjs","test":"node --test"}}'},
  {path:'src/index.mjs',content:'export const port = 3000;'},
  {path:'src/routes.mjs',content:'export const routes = ["/status"];'},
  {path:'src/state.mjs',content:'export const state = {ready: false};'},
  {path:'test/status.test.mjs',content:'import test from "node:test"; test("status", () => {});'},
];
const responses=[
  ['空仓库生成框架并把初版代码留在待审 PR', {success:true}],
  ['GitHub 返回默认分支 404，确认其他证据后仍支持初始化', {success:true,refStatus:404}],
  ['已有 README 的仓库沿用当前提交', {success:true,initialized:true}],
  ['默认分支缺失且存在其他分支时不生成代码也不写入', {branches:[{name:'feature'}],error:/其他分支/}],
  ['GitHub 未明确确认空仓时不写入', {commits:[],error:/未确认仓库为空/}],
  ['非空仓原因的 409 不当作空仓库', {refMessage:'Requested ref does not exist',error:/ref does not exist/}],
  ['GitHub 权限不满足时不写入', {refStatus:403,error:/Resource not accessible/}],
  ['默认分支已修改时不初始化旧分支', {defaultBranch:'main',error:/默认分支已变化/}],
  ['根目录含项目文件时要求确认', {initialized:true,tree:[{path:'src',type:'tree',mode:'040000'}],error:/已包含项目文件/}],
  ['模型服务拒绝请求时不初始化空仓', {modelFails:true,error:/模型服务|DeepSeek/}],
  ['模型生成文件未通过校验时不初始化空仓', {invalidScaffold:true,error:/校验|scaffold\.files/}],
  ['生成期间设计变化时不写入', {editDesign:true,error:/项目基线/}],
  ['生成期间远端初始化时不继续写入', {concurrent:'model',error:/默认分支已更新/}],
  ['推送过程中默认分支被先行创建时保留对方提交', {concurrent:'push',error:/未能确认空仓库初始化/}],
  ['默认分支拒绝推送时不写 PR', {denyPush:true,error:/未能确认空仓库初始化/}],
];

for(const [label,options] of responses)test(label,()=>exercise(options));

let fixture,app,mock;
test.before(async()=>{
  mock=createServer(async(req,res)=>{
    const reply=(status,body)=>{
      res.writeHead(status,{'Content-Type':'application/json'});
      res.end(JSON.stringify(body));
    };
    try {
      let raw='';
      for await(const chunk of req)raw+=chunk;
      const body=raw?JSON.parse(raw):null;
      const route=new URL(req.url,'http://127.0.0.1');
      const path=route.pathname.replace('/repos/'+repo,'');
      const f=fixture;
      const head=()=>f.head();
      const {opts}=f;
      if(path==='/chat/completions'){
        f.modelCalls++;
        if(opts.modelFails)return reply(401,{message:'Invalid fixture key'});
        assert.ok(body.messages.some(m=>m.content.includes('查看初始化流程')));
        if(opts.editDesign)await f.editDesign();
        if(opts.concurrent==='model')f.writerCommit('peer from model');
        return reply(200,{choices:[{message:{content:JSON.stringify({scaffold:{files:opts.invalidScaffold?[]:files,
          testCommand:'npm test',notes:'Fixture initial Web project'}})}}]});
      }
      if(req.method!=='GET')f.writes.push(path);
      if(path===''&&req.method==='GET')return reply(200,{full_name:repo,owner:{login:'fixture'},name:'web-app',archived:false,default_branch:opts.defaultBranch||branch});
      if(path==='/branches'&&req.method==='GET'){
        assert.equal(route.searchParams.get('per_page'),'1');
        return reply(200,opts.branches||(head()?[{name:branch}]:[]));
      }
      if(path==='/commits'&&req.method==='GET'){
        if(Object.hasOwn(opts,'commits'))return reply(200,opts.commits);
        return head()?reply(200,[{sha:head()}]):reply(409,{message:'Git Repository is empty.'});
      }
      if(path==='/pulls'&&req.method==='GET')return reply(409,{message:'Git Repository is empty.'});
      if(path==='/git/ref/heads/'+branch&&req.method==='GET'){
        if(head())return reply(200,{object:{sha:head()}});
        return reply(opts.refStatus||409,{message:opts.refMessage||(opts.refStatus===403?'Resource not accessible':'Git Repository is empty.')});
      }
      if(path==='/git/trees/'+head()&&req.method==='GET'){
        return reply(200,{tree:opts.tree||[{path:'README.md',type:'blob',mode:'100644'}]});
      }
      if(path==='/git/refs'&&req.method==='POST'){
        assert.equal(body.sha,head());
        assert.match(body.ref,/^refs\/heads\/weft\/scaffold-[a-f0-9]+$/);
        f.candidateBranch=body.ref.slice('refs/heads/'.length);
        return reply(201,{ref:body.ref});
      }
      if(path==='/git/ref/heads/'+encodeURIComponent(f.candidateBranch)&&req.method==='GET')return reply(200,{object:{sha:head()}});
      if(path==='/git/commits/'+head()&&req.method==='GET')return reply(200,{tree:{sha:'base-tree'}});
      if(path==='/git/trees'&&req.method==='POST'){
        assert.equal(body.base_tree,'base-tree');
        assert.deepEqual(body.tree.map(({path,content})=>({path,content})),files);
        return reply(201,{sha:'candidate-tree'});
      }
      if(path==='/git/commits'&&req.method==='POST'){
        assert.deepEqual(body.parents,[head()]);
        assert.equal(body.tree,'candidate-tree');
        return reply(201,{sha:candidate});
      }
      if(path==='/git/refs/heads/'+encodeURIComponent(f.candidateBranch)&&req.method==='PATCH'){
        assert.deepEqual(body,{sha:candidate,force:false});
        return reply(200,{object:{sha:candidate}});
      }
      if(path==='/pulls'&&req.method==='POST'){
        assert.equal(body.base,branch);
        assert.equal(body.head,f.candidateBranch);
        return reply(201,{number:17,state:'open',html_url:'https://github.com/'+repo+'/pull/17'});
      }
      throw new Error('unexpected fixture route '+req.method+' '+path);
    }catch(e){
      fixture.failure=e;
      reply(500,{message:'Fixture rejected a request'});
    }
  });
  mock.listen(0,'127.0.0.1');
  await once(mock,'listening');
  const endpoint='http://127.0.0.1:'+mock.address().port;
  Object.assign(process.env,{GITHUB_API_BASE:endpoint,GITHUB_TOKEN:'fixture-token',
    DEEPSEEK_BASE:endpoint,DEEPSEEK_API_KEY:'fixture-key',PORT:'0'});
  const {startServer}=await import('../server/index.mjs');
  app=startServer();
  await once(app,'listening');
});

test.after(async()=>{
  if(app){app.closeAllConnections();await new Promise(r=>app.close(r));}
  mock.closeAllConnections();await new Promise(r=>mock.close(r));
});

async function exercise(opts){
  const task=await import('../src/v2/store.mjs');
  const {project:{id}}=await task.createProject({idea:'查看初始化流程',actor:owner});
  await task.updateProject(id,d=>{
    d.github={owner:owner.login,repo:'web-app',defaultBranch:branch};
    d.clarify.status='confirmed';d.clarify.summary={goal:'查看初始化流程',users:'开发者'};
    d.framework.status='confirmed';d.framework.modules=[{id:'M1',name:'状态'}];
    d.framework.interfaces=[{id:'I1',module:'M1',name:'状态',method:'GET',path:'/status'}];
    d.architecture.status='confirmed';d.architecture.folders=[{path:'src',purpose:'源码'}];
    d.project.step='progress';
  });
  const scenario=join(root,id),remote=join(scenario,'remote.git'),writer=join(scenario,'writer');
  await mkdir(scenario);
  git(scenario,'init','--bare','--initial-branch='+branch,remote);
  git(scenario,'init','--initial-branch='+branch,writer);
  const cfg=join(scenario,'config');
  const baseRef='refs/heads/'+branch;
  await writeFile(cfg,'[url "file://'+remote+'"]\n\tinsteadOf = https://github.com/'+repo+'.git\n');
  process.env.GIT_CONFIG_GLOBAL=cfg;
  function peerCommit(message,push=true){
    git(writer,'-c','user.name=Fixture','-c','user.email=fixture@example.invalid','commit','--no-gpg-sign','--allow-empty','-m',message);
    const sha=git(writer,'rev-parse','HEAD');
    git(writer,'push',remote,sha+':refs/heads/'+(push?branch:'pending-peer'));
    return sha;
  }
  let peer=opts.initialized?peerCommit('existing project'):null;
  if(opts.concurrent==='push'){
    peer=peerCommit('concurrent project',false);
    git(remote,'update-ref','-d','refs/heads/pending-peer');
    await writeFile(join(remote,'hooks','pre-receive'), `#!/bin/sh
unset GIT_QUARANTINE_PATH GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES
git update-ref "${baseRef}" "${peer}"
`,{mode:0o700});
  }
  if(opts.denyPush)await writeFile(join(remote,'hooks','pre-receive'),'#!/bin/sh\nexit 1\n',{mode:0o700});
  fixture={opts,modelCalls:0,writes:[],editDesign:()=>task.updateProject(id,d=>{d.clarify.summary.goal='变更设计';}),
    head:()=>{try{return git(remote,'show-ref','--hash','--verify',baseRef);}catch{return null;}},
    writerCommit:message=>{peer=peerCommit(message);}};
  const client=(path,body)=>fetch('http://127.0.0.1:'+app.address().port+path,body?
    {method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:undefined);
  if(opts.success&&!opts.initialized){
    const linked=await client('/api/v2/project/github/sync',{project:id});
    const result=await linked.json();
    assert.equal(linked.status,200,result.error);
    assert.deepEqual(result.github.pulls,[]);
  }
  const start=await client('/api/v2/project/scaffold',{project:id});
  assert.equal(start.status,202);
  let {job}=await start.json();
  for(let i=0;i<160&&job.status==='running';i++){
    await new Promise(r=>setTimeout(r,50));
    ({job}=await client('/api/ai/jobs/'+job.id).then(r=>r.json()));
  }
  if(fixture.failure)throw fixture.failure;
  const doc=await task.readProject(id);
  if(opts.success){
    assert.equal(job.status,'done',job.error?.message);
    assert.equal(fixture.modelCalls,1);
    assert.equal(doc.scaffold.pr,17);
    assert.equal(doc.scaffold.commit,candidate);
    assert.equal(doc.github.pulls[0].headSha,candidate);
    if(opts.initialized)assert.equal(fixture.head(),peer);
    else {
      assert.deepEqual(git(remote,'ls-tree','--name-only',baseRef).split('\n'),['README.md']);
      assert.equal(git(remote,'show',baseRef+':README.md'),'# Project\n\nInitial commit created by Weft.');
      assert.equal(git(remote,'rev-list','--count',baseRef),'1');
    }
  } else {
    assert.equal(job.status,'error',JSON.stringify(job));
    assert.match(job.error.message,opts.error);
    assert.deepEqual(fixture.writes,[]);
    assert.ok(!doc.scaffold);
    assert.equal(fixture.head(),peer);
    assert.equal(fixture.modelCalls,opts.invalidScaffold?2:Number(Boolean(opts.modelFails||opts.editDesign||opts.concurrent||opts.denyPush)));
  }
}
