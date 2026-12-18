import test from 'node:test';
import assert from 'node:assert/strict';
import {updateBoard,trackBoard} from '../src/v2/planning.mjs';
import {setTaskPull,taskEvidence,taskHandoff} from '../src/v2/handoff.mjs';
import {createProject,updateProject,readProject,saveFramework,saveTasks} from '../src/v2/store.mjs';
import {syncTaskPulls} from '../src/v2/sync.mjs';
import {once} from 'node:events';
import {startServer} from '../server/index.mjs';

const owner={role:'owner',login:'repo-owner'};
const fixture=()=>({project:{name:'Demo'},clarify:{summary:{goal:'Verify task release'}},framework:{modules:[{id:'M1',name:'Work'}],interfaces:[],tasks:[]},
  team:{ownerLogin:'repo-owner',members:[{login:'Test-Member',name:'Member'}]}});
test('计划状态、导入、排序、提及和迭代指标使用同一组工作项',()=>{
  const doc=fixture();
  const write=body=>updateBoard(doc,body,owner);
  write({plan:{kind:'release',name:'2.0',status:'active',target:'2027-01-04',summary:'交付功能'}});
  assert.throws(()=>write({plan:{kind:'release',name:'2.0',status:'done'}}),e=>e.status===409);
  assert.throws(()=>write({plan:{kind:'release',name:'2.0',target:'2027-02-30'}}),e=>e.status===422);
  write({import:{workItems:[{id:'T1',title:'交付',sprint:'S1',release:'2.0',status:'done',estimate:3},{id:'T2',title:'开始',sprint:'S1',estimate:2,dependsOn:['T1']}]}});
  assert.throws(()=>write({import:{workItems:[{id:'T1',title:'重复'}]}}),e=>e.status===422);
  assert.throws(()=>write({remove:'T1'}),e=>e.status===409);
  write({rank:{task:'T2',before:'T1'}});
  assert.deepEqual(doc.framework.tasks.map(t=>t.id),['T2','T1']);
  write({comment:'请 @test-member 和 @Test-Member 核对',task:'T2'});
  assert.deepEqual(doc.board.activity.at(-1).mentions,['test-member']);
  write({plan:{kind:'release',name:'2.0',status:'done'}});
  assert.equal(doc.board.plans[0].status,'done');
  trackBoard(doc,null,'repo-owner','2026-12-18T00:00:00Z');
  assert.deepEqual(doc.board.history[0].sprint.S1,{left:2,total:2,done:1,points:3});
  assert.throws(()=>updateBoard(doc,{rank:{task:'T2',before:'T1'}},{role:'member',editTasks:['M1']}),e=>e.status===403);
});

test('开发交接绑定已确认基线，远端 PR 状态回写保留任务证据',()=>{
  const doc=fixture();
  const task={id:'T1',title:'验证 Web',module:'M1',status:'todo',acceptance:['打开页面']};
  doc.framework.tasks.push(task);
  assert.throws(()=>taskHandoff(doc,task),e=>e.status===409);
  doc.baseline={revs:{requirements:3,framework:4,interfaces:2,architecture:7}};
  doc.delivery={baseline:doc.baseline};
  doc.github={fullName:'example/repo',defaultBranch:'main'};
  assert.match(taskHandoff(doc,task),/requirements.*3/);
  assert.match(taskHandoff(doc,task),/打开页面/);
  const pull={number:6,state:'open',head:'feature',base:'main',headSha:'a'.repeat(40)};
  setTaskPull(task,doc.github.fullName,pull,doc.baseline);
  assert.equal(task.status,'doing');
  setTaskPull(task,doc.github.fullName,{...pull,state:'closed',merged:true,mergeCommit:'b'.repeat(40)});
  assert.equal(task.status,'done');
  assert.equal(task.pull.mergeCommit.length,40);
  doc.checks=[{id:'check1',taskId:'T1',status:'passed',commit:pull.headSha},{id:'check2',taskId:'T1',status:'failed',commit:'d'.repeat(40)}];
  doc.reviews=[{id:'latest',pr:6,commit:pull.headSha,verdict:'pass',human:{approved:true}},{id:'older',pr:6,commit:'d'.repeat(40),verdict:'pass'}];
  const evidence=taskEvidence(doc,task);
  assert.equal(evidence.baseline.current,true);
  assert.deepEqual(evidence.checks.map(c=>c.current),[true,false]);
  assert.deepEqual(evidence.reviews.map(r=>r.id),['latest']);
  doc.delivery.baseline=null;
  assert.equal(taskEvidence(doc,task).baseline.current,false);
  assert.equal(taskEvidence({...doc,github:{fullName:'other/repo'}},task).reviews.length,0);
});

test('迭代完成时记录点数与工作项，后续重估不改变原记录',async()=>{
  const {project}=await createProject({idea:'核对迭代历史统计和重开后的完成口径'});
  const write=body=>updateProject(project.id,d=>{updateBoard(d,body,owner);});
  await updateProject(project.id,d=>{d.framework.modules=[{id:'M1',name:'交付'}];});
  const plan={kind:'sprint',name:'S1'};
  await write({plan:{...plan,status:'active'}});
  await write({items:[{id:'T1',module:'M1',title:'交付',sprint:'S1',status:'done',estimate:3}]});
  const closed=(await write({plan:{...plan,status:'done'}})).board.plans[0];
  assert.ok(closed.completedAt);
  assert.deepEqual(closed.completion,{items:1,points:3});
  await write({items:[{id:'T1',estimate:8}]});
  const amended=(await write({plan:{...plan,summary:'保留原统计'}})).board.plans[0];
  assert.equal(amended.completedAt,closed.completedAt);
  assert.deepEqual(amended.completion,closed.completion);
  assert.equal((await write({plan:{...plan,status:'active'}})).board.plans[0].completion,undefined);
  await write({plan:{...plan,status:'done'}});
  assert.deepEqual((await readProject(project.id)).board.plans[0].completion,{items:1,points:8});
});

test('计划接口拒绝旧版本并保持已录入的发布说明',async()=>{
  const a=await createProject({idea:'给软件团队验证路线图版本冲突'});
  const project=a.project.id;
  await updateProject(project,d=>{d.framework.modules=[{id:'M1',name:'交付'}];});
  process.env.PORT='0';
  const server=startServer();await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/v2/project/board';
  try{
    const saved=await readProject(project);
    const plan={kind:'release',name:'2.1',summary:'第一版说明'};
    const write=summary=>fetch(url,{method:'PATCH',headers:{'Content-Type':'application/json'},body:JSON.stringify({project,
      expectedRev:saved.delivery.versions.tasks.rev,expectedBoardRev:0,plan:{...plan,summary}})});
    assert.equal((await write(plan.summary)).status,200);
    assert.equal((await write('其他标签页旧编辑')).status,409);
    assert.equal((await readProject(project)).board.plans[0].summary,plan.summary);
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});

test('旧框架和任务保存保留现有工作项和交付证据',async()=>{
  const initial=await createProject({idea:'验证两种编辑入口不覆盖交付记录'});
  const doc=await updateProject(initial.project.id,d=>{
    d.framework.modules=[{id:'M1',name:'任务模块'}];
    d.framework.tasks=[{id:'T1',module:'M1',title:'交付',status:'doing',sprint:'S1',issue:3,
      pull:{repo:'example/repo',number:6,sha:'a'.repeat(40),state:'open'}},
    {id:'T2',module:'M1',title:'子事项',dependsOn:['T1']}];
  });
  const changed=await saveFramework(doc,{modules:doc.framework.modules,tasks:[{id:'T1',title:'新标题',module:'M1'}]});
  assert.equal(changed.framework.tasks[0].pull.number,6);
  assert.equal(changed.framework.tasks[0].sprint,'S1');
  assert.equal(changed.framework.tasks[0].title,'新标题');
  assert.deepEqual(changed.framework.tasks[1].dependsOn,['T1']);
  assert.equal((await saveTasks(changed,[])).framework.tasks.length,2);
  await assert.rejects(saveFramework(changed,{modules:[],tasks:[]}),e=>e.status===409);
});

test('关联 PR 的后台更新覆盖全部开放项，按 webhook 编号同步重开的项',async()=>{
  const preset=await createProject({idea:'验证团队多个并行 PR 的状态同步'});
  const repo='example/repo';
  const doc=await updateProject(preset.project.id,d=>{
    d.github={owner:'example',repo:'repo',defaultBranch:'main'};
    d.framework.modules=[{id:'M1',name:'协作'}];
    d.framework.tasks=Array.from({length:14},(_,i)=>({id:'T'+i,title:'任务 '+i,module:'M1',
      status:'doing',pull:{repo,number:i+1,sha:'a'.repeat(40),state:i<13?'open':'closed'}}));
  });
  const previous=process.env.GITHUB_TOKEN,net=globalThis.fetch,calls=[];
  process.env.GITHUB_TOKEN='fixture-only';
  globalThis.fetch=(url,options)=>{
    const path=new URL(url).pathname;
    if(!path.startsWith('/repos/example/repo/pulls/'))return net(url,options);
    const number=Number(path.split('/').at(-1));calls.push(number);
    return Promise.resolve(Response.json({number,state:number===13?'closed':'open',merged:number===13,
      merge_commit_sha:'b'.repeat(40),head:{sha:'a'.repeat(40),ref:'feature'},base:{ref:'main'}}));
  };
  try{
    const {doc:next}=await syncTaskPulls(doc);
    assert.equal(calls.length,13);
    assert.equal(next.framework.tasks[12].status,'done');
    assert.equal(next.framework.tasks[12].pull.state,'merged');
    const {doc:last}=await syncTaskPulls(next,14);
    assert.equal(last.framework.tasks[13].pull.state,'open');
    assert.equal(calls.at(-1),14);
  }finally{
    globalThis.fetch=net;
    if(previous===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=previous;
  }
});

test('PR 同步核对已批准的源提交与目标分支，保留人工决定并幂等补登记',async()=>{
  const preset=await createProject({idea:'验证重启后补登记独立审核的结果'});
  const project=preset.project.id,repo='example/recover';
  const head='a'.repeat(40),base='b'.repeat(40),commit='f'.repeat(40);
  const human={approved:true,by:'负责人',note:'已验证',via:'approval',approvalId:'ap_12345678'};
  const doc=await updateProject(project,d=>{
    d.github={owner:'example',repo:'recover',defaultBranch:'main',pulls:[{number:7,state:'open'}]};
    d.scaffold={status:'pr_open',branch:'feature',pr:7,commit:head};
    d.reviews=[
      {id:'rv_keeper',pr:7,base:'main',commit:head,baseCommit:base,status:'approved',human},
      {id:'rv_no_approval',pr:8,base:'main',commit:head,baseCommit:base,status:'approved',human:{approved:true}}
    ];
  });
  const oldToken=process.env.GITHUB_TOKEN,net=globalThis.fetch;
  let remoteHead='c'.repeat(40),remoteTarget='main',remoteState='closed',calls=0;
  process.env.GITHUB_TOKEN='fixture-only';
  globalThis.fetch=(url,options)=>{
    const path=new URL(url).pathname;
    if(path!=='/repos/'+repo+'/pulls/7')return net(url,options);
    assert.equal(options.method,'GET');
    calls++;
    return Promise.resolve(Response.json({number:7,state:remoteState,merged:remoteState==='closed',merge_commit_sha:commit,
      merged_at:'2026-12-15T12:30:00Z',head:{sha:remoteHead,ref:'feature'},base:{ref:remoteTarget,sha:'d'.repeat(40)}}));
  };
  try{
    const differentHead=await syncTaskPulls(doc);
    assert.equal(differentHead.doc.reviews[0].status,'approved');
    assert.deepEqual(differentHead.pullSync,{recovered:[],unresolved:[7],unavailable:[]});
    remoteHead=head;
    remoteTarget='other';
    assert.equal((await syncTaskPulls(doc)).doc.reviews[0].status,'approved');
    remoteTarget='main';
    remoteState='open';
    assert.equal((await syncTaskPulls(doc)).doc.reviews[0].status,'approved');
    remoteState='closed';
    const {doc:next,pullSync}=await syncTaskPulls(doc,7);
    assert.deepEqual(pullSync,{recovered:[7],unresolved:[],unavailable:[]});
    assert.equal(next.reviews[0].mergeCommit,commit);
    assert.equal(next.reviews[0].mergedAt,'2026-12-15T12:30:00.000Z');
    assert.deepEqual(next.reviews[0].human,human);
    assert.equal(next.reviews[1].status,'approved');
    assert.equal(next.scaffold.status,'merged');
    assert.equal(next.github.pulls.length,0);
    assert.equal(next.reviewAudit.filter(e=>e.action==='merge_synced').length,1);
    assert.deepEqual((await syncTaskPulls(doc,7)).doc.reviewAudit,next.reviewAudit);
    await syncTaskPulls(next);
    assert.equal(calls,5);
  }finally{
    globalThis.fetch=net;
    if(oldToken===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=oldToken;
  }
});

test('框架 PR 同步保留最新提交并区分外部合并和 Weft 审批',async()=>{
  const {project:{id}}=await createProject({idea:'跟踪项目的首个框架 PR'});
  const repo='example/scaffold',url='https://github.com/'+repo+'/pull/7',head='a'.repeat(40),latest='b'.repeat(40);
  let doc=await updateProject(id,d=>{
    d.github={owner:'example',repo:'scaffold'};
    d.scaffold={status:'pr_open',branch:'weft/scaffold',pr:7,prUrl:url,commit:head};
  });
  const token=process.env.GITHUB_TOKEN,net=globalThis.fetch;
  let state='open',merged=false,requests=0;
  process.env.GITHUB_TOKEN='fixture-only';
  globalThis.fetch=(address,options)=>{
    if(new URL(address).pathname!=='/repos/'+repo+'/pulls/7')return net(address,options);
    requests++;
    return Promise.resolve(Response.json({number:7,state,merged,html_url:url,merged_at:'2026-12-15T12:30:00Z',
      head:{ref:'weft/scaffold',sha:latest},base:{ref:'main',sha:head}}));
  };
  try{
    doc=(await syncTaskPulls(doc)).doc;
    assert.equal(doc.github.pulls[0].headSha,latest);
    assert.equal(doc.scaffold.commit,head);
    state='closed';
    doc=(await syncTaskPulls(doc)).doc;
    assert.equal(doc.scaffold.status,'closed');
    assert.equal(doc.github.pulls.length,0);
    state='open';
    doc=(await syncTaskPulls(doc)).doc;
    assert.equal(doc.scaffold.status,'pr_open');
    state='closed';merged=true;
    doc=(await syncTaskPulls(doc)).doc;
    assert.equal(doc.scaffold.status,'merged');
    assert.equal(doc.github.pulls.length,0);
    assert.equal(doc.reviews.length,0);
    assert.equal(doc.reviewAudit?.length||0,0);
    doc=await updateProject(id,d=>{d.github.repo='replacement';d.scaffold.status='pr_open';});
    const next=await syncTaskPulls(doc);
    assert.equal(requests,4);
    assert.equal(next.doc.scaffold.status,'pr_open');
  }finally{
    globalThis.fetch=net;
    if(token===undefined)delete process.env.GITHUB_TOKEN;else process.env.GITHUB_TOKEN=token;
  }
});
