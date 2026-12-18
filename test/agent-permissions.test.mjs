import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {createServer} from 'node:http';
import {setTimeout as delay} from 'node:timers/promises';
import {startServer} from '../server/index.mjs';
import {githubSessionCookie} from '../src/v2/auth.mjs';
import {createProject,readProject,updateProject} from '../src/v2/store.mjs';
import {get,put} from '../server/agent/storage.mjs';

const owner={id:17,login:'owner'};
const member={id:21,login:'member',name:'测试成员'};
const other={id:22,login:'observer',name:'观察成员'};
const frame=(delta,finish_reason)=>'data: '+JSON.stringify({choices:[{delta,finish_reason}]})+'\n\n';
const call=(name,args)=>({function:{name,arguments:JSON.stringify(args)}});
const ask=()=>call('ask_user',{questions:[{question:'是否继续调整工作项？'}]});
const tasks=title=>call('update_tasks',{tasks:[{id:'T1',title}]});
const modelReply=value=>typeof value==='string'?frame({content:value},'stop'):
  frame({tool_calls:value.map((c,index)=>({...c,index,id:'call_'+index,type:'function'}))},'tool_calls');
const projectNote='验证 GitHub 成员如何与负责人协作';
const ended=value=>value+'data: [DONE]\n\n';

async function fixture(t,model,options={}){
  const received=[];
  const server=createServer(async(req,res)=>{
    let raw='';
    for await(const chunk of req)raw+=chunk;
    const input=JSON.parse(raw);
    received.push(input);
    try{
      res.setHeader('Content-Type','text/event-stream');
      res.end(ended(modelReply(await model(received.length-1,input))));
    }catch{
      res.writeHead(500);res.end();
    }
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const settings={PORT:'0',DEEPSEEK_BASE:'http://127.0.0.1:'+server.address().port,DEEPSEEK_API_KEY:'local-model',
    LOOM_GITHUB_OAUTH_CLIENT_ID:'local-app',LOOM_GITHUB_OAUTH_CLIENT_SECRET:'local-signature',LOOM_GITHUB_ADMIN_LOGIN:owner.login};
  const prior=Object.fromEntries(Object.keys(settings).map(k=>[k,process.env[k]]));
  Object.assign(process.env,settings);
  let app;
  t.after(async()=>{
    for(const instance of [app,server].filter(Boolean)){instance.closeAllConnections();await new Promise(r=>instance.close(r));}
    for(const [k,v] of Object.entries(prior))if(v===undefined)delete process.env[k];else process.env[k]=v;
  });
  const {project:{id}}=await createProject({idea:projectNote,actor:owner});
  await updateProject(id,d=>{
    d.framework.modules=[{id:'M1',name:'门户'}];
    d.framework.tasks=[{id:'T1',module:'M1',title:'原任务'}];
    d.team.members.push({...member,githubId:member.id,editTasks:['M1'],editModules:['M1']},{...other,githubId:other.id});
    if(options.stepwise)d.policy={...d.policy,mode:'stepwise'};
  });
  app=startServer();
  await once(app,'listening');
  const base='http://127.0.0.1:'+app.address().port;
  const thread='/api/v2/agent/threads/t_'+id.slice(2);
  const api=(who,path,body)=>fetch(base+path,{method:body?'POST':'GET',signal:AbortSignal.timeout(5000),
    headers:{cookie:githubSessionCookie({headers:{},socket:{}},who).split(';')[0],'Content-Type':'application/json'},
    ...(body?{body:JSON.stringify(body)}:{})});
  const snapshot=()=>api(owner,thread).then(r=>r.json());
  const wait=async(status,visible=()=>true)=>{
    for(let i=0;i<200;i++){
      const view=await snapshot();
      if(view.run?.status===status&&visible(view))return view;
      if(view.run?.status==='failed')assert.fail(view.run.error.message);
      await delay(10);
    }
    assert.fail('没有达到运行状态 '+status);
  };
  const turn=(who,message)=>api(who,thread+'/turns',{message});
  const tryAction=async(who,path,body)=>{
    for(let i=0;i<20;i++){
      const result=await api(who,path,body);
      if(result.status!==409)return result;
      const error=await result.json();
      if(!error.error.includes('就绪'))return new Response(JSON.stringify(error),{status:409});
      await delay(10);
    }
    assert.fail('运行没有就绪');
  };
  return {id,thread,api,turn,wait,tryAction,received};
}

test('负责人代答后，工具和产物审计仍归原发起人',async t=>{
  const {id,thread,api,turn,wait,tryAction,received}=await fixture(t,step=>[
    [ask(),tasks('成员确认后的任务')],'任务已核对'
  ][step]);
  assert.equal((await turn(member,'更新工作项')).status,202);
  const pending=await wait('waiting_user');
  const path='/api/v2/agent/questions/'+pending.pending.questions[0].id+'/answers';
  assert.equal((await tryAction(other,path,{message:'调整工作项'})).status,403);
  assert.equal((await tryAction(owner,path,{message:'确认调整'})).status,202);
  const finished=await wait('completed');
  assert.equal(finished.run.actor.id,member.id);
  const doc=await readProject(id);
  assert.equal(doc.framework.tasks[0].title,'成员确认后的任务');
  assert.equal(doc.delivery.audit.at(-1).actor,member.login);
  assert.equal(finished.events.find(e=>e.type==='question.answered').actor.id,owner.id);
  assert.ok(received.every(input=>input.tools.some(t=>t.function.name==='update_tasks')));
  assert.ok(received.every(input=>input.tools.every(t=>!['update_requirements','merge_pr','get_pr_diff','review_pr','delete_project'].includes(t.function.name))));
  const updated=await api({...member,login:'renamed'},thread).then(r=>r.json());
  assert.equal(updated.project.access.id,member.id);
});

test('逐步审批只批准发起人有权限的操作，同一批次的下一步仍要审批',async t=>{
  const {id,turn,wait,tryAction,received}=await fixture(t,step=>[
    [tasks('第一条经批准'),tasks('第二条待批'),call('update_requirements',{requirements:{goal:'不在成员授权内'}})],
    '已记录审批结果'
  ][step],{stepwise:true});
  assert.equal((await turn(member,'调整两条工作项')).status,202);
  const first=await wait('waiting_approval');
  const approve=id=>'/api/v2/agent/approvals/'+id;
  const firstId=first.pending.approvals[0].id;
  assert.equal((await tryAction(member,approve(firstId),{decision:'approved'})).status,403);
  assert.equal((await tryAction(owner,approve(firstId),{decision:'approved'})).status,202);
  // Wait for the next checkpoint, not just the preceding status.
  let second;
  for(let n=0;n<200;n++){
    second=await wait('waiting_approval');
    if(second.pending.approvals[0]?.id!==firstId)break;
    await delay(10);
  }
  const secondId=second.pending.approvals[0]?.id;
  assert.ok(secondId&&secondId!==firstId);
  assert.equal((await readProject(id)).framework.tasks[0].title,'第一条经批准');
  assert.equal((await tryAction(owner,approve(secondId),{decision:'rejected'})).status,202);
  await wait('completed');
  const current=await readProject(id);
  assert.equal(current.clarify.summary,null);
  assert.equal(current.framework.tasks[0].title,'第一条经批准');
  assert.equal(JSON.parse(received.at(-1).messages.at(-1).content).code,'PERMISSION_DENIED');
});

test('撤销编辑授权后，代答仍可继续讨论，保存被阻止',async t=>{
  const {id,turn,wait,tryAction,received}=await fixture(t,step=>step===0?[ask(),tasks('需要授权')]: '已记录授权变化');
  assert.equal((await turn(member,'核对任务')).status,202);
  const view=await wait('waiting_user');
  await updateProject(id,d=>{d.team.members.find(m=>m.githubId===member.id).editTasks=[];});
  assert.equal((await tryAction(owner,'/api/v2/agent/questions/'+view.pending.questions[0].id+'/answers',{message:'请继续'})).status,202);
  await wait('completed');
  assert.equal((await readProject(id)).framework.tasks[0].title,'原任务');
  assert.ok(!received.at(-1).tools.some(t=>t.function.name==='update_tasks'));
  assert.ok(received.at(-1).messages.some(m=>m.role==='tool'&&JSON.parse(m.content).code==='PERMISSION_DENIED'));
});

test('成员被移除后，原订阅停止推送，负责人可取消该运行',async t=>{
  const {id,thread,api,turn,wait,tryAction}=await fixture(t,()=>[ask()]);
  assert.equal((await turn(member,'需要继续澄清')).status,202);
  // Use the persisted question event as the subscription cursor, since the
  // run can already be waiting while the event is still being appended.
  const view=await wait('waiting_user',view=>view.events.some(e=>e.type==='question.asked'&&e.runId===view.run.id));
  const stream=await api(member,thread+'/events?format=sse&after='+view.lastSeq);
  assert.equal(stream.status,200);
  const reader=stream.body.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value),/connected/);
  const next=api(member,thread+'/events?format=json&wait=1&after='+view.lastSeq);
  await updateProject(id,d=>{d.team.members=d.team.members.filter(m=>m.githubId!==member.id);});
  assert.equal((await tryAction(owner,'/api/v2/agent/questions/'+view.pending.questions[0].id+'/answers',{message:'准备继续'})).status,403);
  assert.equal((await tryAction(owner,'/api/v2/agent/runs/'+view.run.id+'/cancel',{})).status,202);
  assert.equal((await reader.read()).done,true);
  assert.equal((await next).status,403);
});

test('由负责人恢复中断的成员执行时，新运行保留原发起人',async t=>{
  const {thread,api,wait,received}=await fixture(t,step=>step===0?[call('get_project_state',{})]:'恢复完成');
  const snapshot=await api(owner,thread).then(r=>r.json());
  const interrupted={id:'r_1234abcd',threadId:snapshot.thread.id,projectId:snapshot.thread.projectId,
    actor:{kind:'user',...member},status:'running',mode:'execute'};
  await put('runs',interrupted);
  await put('threads',{...snapshot.thread,activeRunId:interrupted.id});
  assert.equal((await api(owner,'/api/v2/agent/runs/'+interrupted.id+'/continue',{})).status,202);
  const recovered=await wait('completed');
  assert.equal(recovered.run.resumeOf,interrupted.id);
  assert.equal(recovered.run.actor.id,member.id);
  assert.equal((await get('runs',interrupted.id)).status,'interrupted');
  assert.ok(received.every(input=>input.tools.every(t=>t.function.name!=='update_requirements')));
});

test('讨论模式不会向模型提供写入审核结果或发起审批的工具',async t=>{
  const {thread,api,wait,received}=await fixture(t,step=>step===0?[
    call('request_approval',{title:'是否继续',summary:'讨论用例'}),call('review_pr',{pr:1})
  ]:'仅提供建议');
  assert.equal((await api(owner,thread+'/turns',{message:'讨论交付方案',discuss:true})).status,202);
  const view=await wait('completed');
  assert.ok(received.every(input=>input.tools.every(t=>!['request_approval','review_pr','update_tasks'].includes(t.function.name))));
  assert.equal(view.events.filter(e=>e.type==='tool.result'&&!e.data.ok).length,2);
  assert.equal(view.pending.approvals.length,0);
});

test('一般确认让成员请求负责人决定，批准不会扩大后续权限',async t=>{
  const {id,turn,wait,api,received}=await fixture(t,step=>step===0?[
    call('request_approval',{title:'确认工作范围',summary:'请负责人确认范围说明'}),
    call('update_requirements',{requirements:{goal:'不在授权范围'}})
  ]:'已记录决定');
  assert.equal((await turn(member,'请确认范围')).status,202);
  const view=await wait('waiting_approval');
  const pending=view.pending.approvals[0];
  assert.equal(pending.kind,'custom');
  assert.equal((await api(owner,'/api/v2/agent/approvals/'+pending.id,{decision:'approved'})).status,202);
  await wait('completed');
  const messages=received.at(-1).messages.filter(m=>m.role==='tool').map(m=>JSON.parse(m.content));
  assert.equal(messages[0].data.approved,true);
  assert.equal(messages[1].code,'PERMISSION_DENIED');
  assert.equal((await readProject(id)).clarify.summary,null);
});
