import test from 'node:test';
import assert from 'node:assert/strict';
import {appendFile,readFile} from 'node:fs/promises';
import {join} from 'node:path';
import {AGENT_DIR,createProject,readProject,updateProject} from '../src/v2/store.mjs';
import {artifact,patchArtifact} from '../server/artifacts.mjs';
import {getSnapshot} from '../src/v2/history.mjs';
import {cancel,ensureThread,get,list,put,resume,snapshotThread,start,startMergeApproval} from '../server/agent/engine.mjs';
import {append,events} from '../server/agent/storage.mjs';

const wait=async(thread,status)=>{
  for(let i=0;i<200;i++){
    const run=(await snapshotThread(await get('threads',thread.id))).run;
    if(run?.status===status)return run;
    await new Promise(r=>setTimeout(r,5));
  }
  assert.fail('缺少状态 '+status);
};
const reply=content=>({message:{role:'assistant',content}});
const call=(name,args)=>({message:{role:'assistant',content:null,tool_calls:[{id:'call_'+name,type:'function',function:{name,arguments:JSON.stringify(args)}}]}});
const fixture=async(model)=>{
  const doc=await createProject({idea:'用于验证智能体重启恢复的演练'});
  const thread=await ensureThread(doc);
  const access={role:'owner',editModules:[],editTasks:[]};
  return {thread,doc,services:{actor:{kind:'user',login:'tester'},current:async()=>({doc:await readProject(doc.project.id),access}),
    access:()=>access,model,names:()=>['get_project_state','ask_user','update_requirements','update_plan']}};
};
test('合并审批过期后需要重新发起，处理中断后不会恢复远端写入',async()=>{
  const {thread,services}=await fixture(()=>assert.fail('审核页的审批不应调用模型'));
  services.names=()=>['merge_pr'];
  services.guard=async()=>({pr:7,review:'rv_fixture'});
  services.execute=()=>assert.fail('过期或中断的合并审批不应执行');
  const request=()=>startMergeApproval(thread,{pr:7,reviewId:'rv_fixture'},services);
  const first=await request();
  const pending=await get('pending',first.pending.id);
  await put('pending',{...pending,expiresAt:'2000-01-01T00:00:00.000Z'});
  await assert.rejects(resume(thread,first.id,{decision:'approved'},services,pending.id),/过期/);
  const second=await request();
  assert.notEqual(first.id,second.id);
  assert.equal((await get('pending',pending.id)).status,'expired');
  await put('pending',{...await get('pending',second.pending.id),status:'approved'});
  await put('runs',{...second,status:'running',pending:null});
  assert.equal((await snapshotThread(await get('threads',thread.id))).run.status,'interrupted');
  await assert.rejects(resume(thread,second.id,{},services),/合并审批已中断/);
  await cancel(thread,second.id,services);
  assert.notEqual((await request()).id,second.id);
});

test('恢复中断运行会记录原运行，先读取状态，禁止直接重放写操作',async()=>{
  let cursor=0;
  const {thread,services,doc}=await fixture(async()=>[
    call('update_requirements',{requirements:{goal:'不应写入'}}),
    call('get_project_state',{}),
    call('update_requirements',{requirements:{goal:'恢复后更新'}}),
    reply('已更新')
  ][cursor++]);
  const interrupted={id:'r_12345678',threadId:thread.id,actor:services.actor,status:'running',mode:'execute',startedAt:new Date().toISOString()};
  await put('runs',interrupted);
  await put('threads',{...thread,activeRunId:interrupted.id});
  assert.equal((await snapshotThread(await get('threads',thread.id))).run.status,'interrupted');
  const result=await resume(thread,interrupted.id,{},services);
  assert.equal(result.restart,true);
  const run=await start(thread,{message:'请继续当前项目的工作',resumeOf:interrupted.id},services);
  assert.notEqual(run.id,interrupted.id);
  await wait(thread,'completed');
  assert.equal((await readProject(doc.project.id)).clarify.summary.goal,'恢复后更新');
  assert.equal((await get('runs',interrupted.id)).status,'interrupted');
  const trail=await events(thread.id);
  assert.equal(trail.filter(e=>e.type==='artifact.updated').length,1);
  assert.ok(trail.some(e=>e.type==='tool.result'&&e.data.ok===false));
});
test('暂停预算后继续同一运行，事件尾损伤不使事件读取失败',async()=>{
  let step=0;
  const {thread,services}=await fixture(async()=>step++<24?call('update_plan',{steps:[{title:'处理',status:'pending'}]}):reply('完成'));
  const run=await start(thread,{message:'制定计划'},services);
  assert.equal((await wait(thread,'paused_budget')).step,24);
  await new Promise(r=>setTimeout(r,20));
  assert.equal((await resume(thread,run.id,{},services)).run.id,run.id);
  assert.equal((await wait(thread,'completed')).step,25);
  // The terminal run record is saved before the matching timeline event.
  let finalEvent;
  for(let i=0;i<200;i++){
    finalEvent=(await events(thread.id)).at(-1);
    if(finalEvent?.type==='run.ended')break;
    await new Promise(r=>setTimeout(r,5));
  }
  assert.equal(finalEvent?.type,'run.ended');
  const file=join(AGENT_DIR,'events',thread.id+'.jsonl');
  await appendFile(file,'{"seq":');
  const prev=(await events(thread.id)).at(-1);
  assert.equal(prev.seq,finalEvent.seq);
  const entry=await append(thread,null,'system.notice',{kind:'system'},{message:'恢复后可读'});
  assert.equal(entry.seq,prev.seq+1);
  assert.equal((await events(thread.id)).at(-1).seq,entry.seq);
  assert.equal((await list('runs')).some(r=>r.id.includes('.messages')),false);
});
test('仅讨论模式即使模型要求修改也不会写入',async()=>{
  let step=0;
  const {thread,services,doc}=await fixture(async()=>step++?reply('建议') : call('update_requirements',{requirements:{goal:'禁止写入'}}));
  await start(thread,{message:'只给建议',discuss:true},services);
  await wait(thread,'completed');
  assert.equal((await readProject(doc.project.id)).clarify.summary,null);
});

test('审批驳回和批准后的执行失败都出现在会话时间线',async()=>{
  for(const decision of ['rejected','approved']){
    let step=0,executions=0,toolResult;
    const {thread,services}=await fixture(async({messages})=>{
      if(step++===0)return call('close_pr',{pr:9});
      toolResult=JSON.parse(messages.at(-1).content);
      return reply('已收到结果');
    });
    services.names=()=>['close_pr'];
    services.execute=async()=>{
      executions++;
      throw Object.assign(new Error('PR 已被关闭'),{status:409});
    };
    const run=await start(thread,{message:'结束这个测试 PR'},services);
    const waiting=await wait(thread,'waiting_approval');
    await new Promise(r=>setTimeout(r,20));
    await resume(thread,run.id,{decision},services,waiting.pending.id);
    await wait(thread,'completed');
    assert.equal(executions,decision==='approved'?1:0);
    assert.deepEqual(toolResult.ok,false);
    const row=(await events(thread.id)).find(e=>e.type==='tool.result'&&e.data.name==='close_pr');
    assert.equal(row.data.ok,false);
    assert.equal(row.data.summary,decision==='approved'?'PR 已被关闭':'负责人驳回了这项操作');
  }
});

test('智能体删除审批要求负责人输入准确目标，拒绝和过时审批不执行',async()=>{
  for(const mode of ['correct','reject','rename']){
    let step=0,executions=0;
    const {thread,services,doc}=await fixture(async()=>step++?reply('删除流程结束'):call('delete_project',{}));
    const name=doc.project.name;
    services.names=()=>['delete_project'];
    services.execute=async()=>{executions++;return {deleted:true};};
    const run=await start(thread,{message:'删除这个隔离测试项目'},services);
    const waiting=await wait(thread,'waiting_approval');
    await new Promise(r=>setTimeout(r,20));
    const id=waiting.pending.id;
    const pending=await get('pending',id);
    assert.equal(pending.details.name,name);
    assert.equal(pending.details.recoverable,false);
    await assert.rejects(resume(thread,run.id,{decision:'approved',note:'其他项目'},services,id),/输入完整/);
    assert.equal((await get('pending',id)).status,'pending');
    if(mode==='rename'){
      await updateProject(doc.project.id,p=>{p.project.name='更名后的项目';});
      await assert.rejects(resume(thread,run.id,{decision:'approved',note:name},services,id),{status:409});
    }
    assert.equal(executions,0);
    await resume(thread,run.id,mode==='correct'?{decision:'approved',note:name}:{decision:'rejected'},services,id);
    await wait(thread,'completed');
    assert.equal(executions,mode==='correct'?1:0);
  }
});

test('智能体读取并更新项目交付计划，旧版本写入被拒绝',async()=>{
  let step=0;
  const plan={kind:'sprint',name:'验证迭代',target:'2027-01-04',expectedBoardRev:0,expectedTaskRev:0};
  const {thread,services,doc}=await fixture(async()=>[
    call('get_delivery_plan',{}),
    call('update_delivery_plan',plan),
    call('update_delivery_plan',{...plan,summary:'不能覆盖旧版本'}),
    reply('已创建迭代')
  ][step++]);
  services.names=()=>['get_delivery_plan','update_delivery_plan'];
  await start(thread,{message:'创建一项验证迭代计划'},services);
  await wait(thread,'completed');
  const current=await readProject(doc.project.id);
  assert.equal(current.board.plans[0].target,plan.target);
  assert.equal(current.board.plans[0].summary,'');
  const trail=await events(thread.id);
  assert.equal(trail.filter(e=>e.type==='board.updated').length,1);
  assert.ok(trail.some(e=>e.type==='tool.result'&&e.data.ok===false));
});

test('逐步确认锁定设计版本，分开确认接口与架构并保留负责人和审计记录',async()=>{
  const keys=['requirements','framework','interfaces','architecture'];
  const {thread,services,doc}=await fixture(async()=>queue.shift());
  const id=doc.project.id,improper=['requirements','framework'];
  let queue=[];
  const proposer={...services,current:async()=>({...await services.current(),access:{role:'member'}})};
  services.names=()=>['request_baseline'];
  await updateProject(id,d=>{
    d.policy={mode:'stepwise'};
    d.clarify.summary={goal:'验证工作项协作'};
  });
  queue=[call('request_baseline',{artifacts:improper}),call('request_baseline',{artifacts:['requirements']}),reply('补充真实用户')];
  await start(thread,{message:'请确认已有的设计'},services);
  await wait(thread,'completed');
  let trail=await events(thread.id);
  assert.equal(trail.filter(e=>e.type==='approval.requested').length,0);
  assert.match(trail.filter(e=>e.type==='tool.result')[0].data.summary,/每次只能确认一种/);
  assert.match(trail.filter(e=>e.type==='tool.result')[1].data.summary,/目标用户/);

  const save=await updateProject(id,d=>{
    d.clarify.summary.users='开发团队';
    d.framework.modules=[{id:'M1',name:'工作项',responsibility:'分派和查看任务'}];
    d.framework.tech=[{name:'Node.js',why:'沿用现有技术栈'}];
    d.framework.interfaces=[{id:'I1',module:'M1',name:'查看任务',method:'GET',path:'/tasks',request:'无',response:'任务列表'}];
    d.architecture.layers=[{name:'服务',responsibility:'处理任务',folders:['src']}];
    d.architecture.folders=[{path:'src',purpose:'服务实现'}];
    d.architecture.decisions=[{question:'技术栈',choice:'Node.js',why:'复用标准库'}];
  });
  const begin=async key=>{
    queue=[call('request_baseline',{artifacts:[key],summary:'核对后确认最新设计'}),reply('已处理确认请求')];
    const run=await start(thread,{message:'请发起 '+key+' 的版本确认'},services);
    const pending=await get('pending',(await wait(thread,'waiting_approval')).pending.id);
    assert.deepEqual(pending.details.artifacts,[{name:key,rev:artifact(save,key).rev}]);
    assert.ok(pending.details.risks.length);
    return {run,pending};
  };
  for(const key of keys){
    const {run,pending}=await begin(key);
    if(key==='interfaces'){
      await assert.rejects(resume(thread,run.id,{decision:'approved'},proposer,pending.id),{status:403});
      await updateProject(id,d=>{d.framework.tasks.push({id:'T1',module:'M1',title:'测试接口'});});
    }
    await resume(thread,run.id,{decision:'approved'},services,pending.id);
    await wait(thread,'completed');
    const saved=await readProject(id);
    assert.equal(artifact(saved,key).confirmed,true);
    assert.deepEqual(saved.artifactVersions[key].confirmedBy,services.actor);
    assert.equal(Boolean(saved.delivery.baseline),key==='architecture');
    if(key==='interfaces'){
      assert.equal(artifact(saved,'architecture').confirmed,false);
      assert.equal(saved.project.step,'architecture');
      await updateProject(id,d=>{d.framework.tasks[0].status='doing';});
      assert.equal(artifact(await readProject(id),'interfaces').confirmed,true);
    }
    if(key==='architecture'){
      assert.equal(saved.baseline.approvalId,pending.id);
      assert.equal(saved.project.step,'progress');
    }
  }
  const finished=await readProject(id);
  queue=[call('request_baseline',{artifacts:['interfaces']}),reply('已确认，无需重复')];
  await start(thread,{message:'是否还需要确认接口'},services);
  await wait(thread,'completed');
  assert.deepEqual((await readProject(id)).delivery,finished.delivery);
  trail=await events(thread.id);
  assert.equal(trail.filter(e=>e.type==='approval.requested').length,4);
  assert.equal(trail.filter(e=>e.type==='baseline.updated').length,4);
});

test('基线审批挂起时若设计内容或确认状态变化，保留请求并拒绝执行',async()=>{
  for(const change of ['content','confirmation']){
    let step=0;
    const {thread,services,doc}=await fixture(async()=>step++?reply('已拒绝'):call('request_baseline',{artifacts:['requirements']}));
    services.names=()=>['request_baseline'];
    const id=doc.project.id;
    await updateProject(id,d=>{d.clarify.summary={goal:'管理待办',users:'项目成员'};});
    const run=await start(thread,{message:'确认当前需求'},services);
    const pending=(await wait(thread,'waiting_approval')).pending.id;
    await updateProject(id,d=>{
      if(change==='content')d.clarify.summary.goal='管理新版待办';
      else d.confirmation={explicitOnly:true,confirm:['requirements'],by:{kind:'user',login:'another-owner'}};
    });
    const updated=await readProject(id);
    await assert.rejects(resume(thread,run.id,{decision:'approved'},services,pending),{status:409});
    assert.equal((await get('pending',pending)).status,'pending');
    assert.deepEqual((await readProject(id)).delivery,updated.delivery);
    await resume(thread,run.id,{decision:'rejected'},services,pending);
    await wait(thread,'completed');
    assert.equal((await events(thread.id)).filter(e=>e.type==='baseline.updated').length,0);
  }
});

test('智能体批量同步需求、接口与验收任务，失败时保留原有设计',async()=>{
  let step=0,updates;
  const {thread,services,doc}=await fixture(async()=>[
    call('apply_design_change',{updates:updates.map(row=>row.artifact==='tasks'?{...row,value:{tasks:[{id:'T1',dependsOn:['T1']}]}}:row)}),
    call('apply_design_change',{updates}),
    call('apply_design_change',{updates:updates.map(row=>row.artifact==='requirements'?{...row,value:{goal:'旧编辑不得覆盖'}}:row)}),
    reply('已同步需求、接口与验收任务'),
  ][step++]);
  services.names=()=>['apply_design_change'];
  const before=await updateProject(doc.project.id,d=>{
    d.clarify.summary={goal:'提供公开注册'};
    d.clarify.status='confirmed';
    d.framework.modules=[{id:'M1',name:'访问控制'}];
    d.framework.interfaces=[{id:'I1',module:'M1',name:'注册',method:'POST',path:'/register'}];
    d.framework.status='confirmed';
    d.framework.tasks=[{id:'T1',module:'M1',title:'注册',status:'doing',
      pull:{repo:'fixture/repo',number:5,state:'open',sha:'a'.repeat(40)}}];
    d.architecture.status='confirmed';
    d.architecture.folders=[{path:'src',purpose:'后端代码'}];
  });
  assert.ok(before.delivery.baseline);
  updates=[
    ['tasks',{tasks:[{id:'T1',title:'受邀注册',acceptance:['没有邀请码时返回 403']}]}],
    ['interfaces',[{id:'I1',auth:'要求有效邀请'}]],
    ['requirements',{goal:'仅限受邀成员注册'}],
  ].map(([key,value])=>({artifact:key,expectedRev:artifact(before,key).rev,value}));
  await start(thread,{message:'只让受邀成员注册，同时同步相关设计和任务'},services);
  await wait(thread,'completed');
  const next=await readProject(doc.project.id);
  assert.equal(next.delivery.rev,before.delivery.rev+1);
  assert.equal(next.clarify.summary.goal,'仅限受邀成员注册');
  assert.equal(next.framework.interfaces[0].auth,'要求有效邀请');
  assert.deepEqual(next.framework.tasks[0].acceptance,['没有邀请码时返回 403']);
  assert.equal(next.framework.tasks[0].pull.number,5);
  assert.equal(next.framework.tasks[0].status,'doing');
  assert.equal(next.delivery.baseline,null);
  assert.equal(next.delivery.stale,true);
  const trail=await events(thread.id);
  const writes=trail.filter(e=>e.type==='artifact.updated');
  assert.equal(writes.length,3);
  assert.deepEqual([...new Set(writes.map(e=>e.data.changeRev))],[next.delivery.rev]);
  assert.equal(trail.filter(e=>e.type==='tool.result'&&e.data.ok===false).length,2);
  const result=trail.find(e=>e.type==='tool.result'&&e.data.ok).data;
  assert.deepEqual(result.artifacts.map(row=>row.name),['requirements','interfaces','tasks']);
  assert.deepEqual(result.data,{beforeRev:before.delivery.rev,changeRev:next.delivery.rev,baselineState:{complete:false,stale:true}});
  const previous=await getSnapshot(AGENT_DIR,next,result.data.beforeRev);
  const current=await getSnapshot(AGENT_DIR,next,result.data.changeRev);
  assert.equal(previous.values.requirements.goal,'提供公开注册');
  assert.equal(current.values.requirements.goal,'仅限受邀成员注册');
  assert.deepEqual(current.values.tasks[0].acceptance,['没有邀请码时返回 403']);
  for(const key of ['framework','architecture'])assert.equal(artifact(next,key).confirmed,true);
  const unchanged=await updateProject(doc.project.id,d=>patchArtifact(d,'framework',{
    expectedRev:artifact(d,'framework').rev,value:{modules:[{id:'M1',name:'访问控制'}],techConstraints:''},
  },{role:'owner'}));
  assert.equal(unchanged.rev,next.rev);
  assert.deepEqual(unchanged.delivery,next.delivery);
});

test('取消等待中的工具后，不执行同批次剩余修改',async()=>{
  let entered;
  const started=new Promise(resolve=>{entered=resolve;});
  const {thread,services,doc}=await fixture(async()=>({message:{role:'assistant',content:null,tool_calls:[
    ...call('run_checks',{command:'npm test'}).message.tool_calls,
    ...call('update_requirements',{requirements:{goal:'不得写入'}}).message.tool_calls
  ]}}));
  services.names=()=>['run_checks','update_requirements'];
  services.execute=async(name,args,{signal})=>{
    assert.equal(name,'run_checks');
    await new Promise((resolve,reject)=>{
      signal.addEventListener('abort',()=>reject(signal.reason),{once:true});
      entered();
    });
  };
  const run=await start(thread,{message:'验证项目'},services);
  await started;
  assert.equal(await cancel(thread,run.id,services),'cancelling');
  await wait(thread,'cancelled');
  assert.equal((await readProject(doc.project.id)).clarify.summary,null);
});

test('项目和想法编号后缀相同也使用不同会话',async()=>{
  const {thread,doc}=await fixture(async()=>reply('完成'));
  const idea={id:'i_'+doc.project.id.slice(2),name:'另一条想法'};
  const ideaThread=await ensureThread(idea,'idea');
  assert.notEqual(ideaThread.id,thread.id);
  assert.equal(ideaThread.ideaId,idea.id);
  assert.equal((await ensureThread(idea,'idea')).id,ideaThread.id);
});
