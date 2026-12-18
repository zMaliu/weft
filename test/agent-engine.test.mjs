import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {startServer} from '../server/index.mjs';
import {createProject,readProject,saveIdeaAnalysis} from '../src/v2/store.mjs';

const fakeKey='test-only';
const tick=()=>new Promise(r=>setTimeout(r,10));
const tool=(name,args)=>({role:'assistant',content:null,tool_calls:[{index:0,id:'call_'+name,type:'function',function:{name,arguments:JSON.stringify(args)}}]});
const reply=content=>({role:'assistant',content});
function modelStream(m){
  const line=obj=>'data: '+JSON.stringify(obj)+'\r\n\r\n';
  const result=line({choices:[{delta:m,finish_reason:m.tool_calls?'tool_calls':'stop'}]})+line({choices:[],usage:{total_tokens:14}})+'data: [DONE]\r\n\r\n';
  const bytes=new TextEncoder().encode(result);
  return new Response(new ReadableStream({start(c){for(let i=0;i<bytes.length;i+=13)c.enqueue(bytes.slice(i,i+13));c.close();}}),{headers:{'Content-Type':'text/event-stream'}});
}

test('原生工具、SSE 回放、问答与批准恢复、快照回滚、看板冲突',async()=>{
  const saved=await createProject({idea:'给小型工程团队建设协作计划'});
  const id=saved.project.id,path='/api/v2/agent/threads/t_'+id.slice(2);
  const original=globalThis.fetch;
  const priorKey=process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY=fakeKey;
  process.env.PORT='0';
  let step=0;
  const messages=[];
  globalThis.fetch=(url,options)=>{
    if(!String(url).endsWith('/chat/completions'))return original(url,options);
    const input=JSON.parse(options.body);
    messages.push(input.messages);
    assert.equal(input.stream,true);
    assert.ok(input.tools.some(t=>t.function.name==='run_checks'));
    return modelStream([
      tool('ask_user',{questions:[{question:'主要为谁使用？',options:[{label:'负责人'},{label:'成员'}]}]}),
      tool('update_requirements',{requirements:{goal:'集中管理工作项',users:'负责人'}}),
      reply('已完成所申请的需求变更。')
    ][step++]);
  };
  const server=startServer();
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const request=async(path,{body,method=body?'POST':'GET'}={})=>{
    const r=await fetch(base+path,{method,...(body?{headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{})});
    return {status:r.status,body:await r.json()};
  };
  const latest=async(status)=>{
    for(let n=0;n<150;n++){
      const result=(await request(path)).body;
      if(result.run?.status===status)return result;
      if(result.run?.status==='failed')assert.fail(JSON.stringify(result.run.error));
      await tick();
    }
    assert.fail('等待状态 '+status);
  };
  try{
    assert.equal((await request('/api/v2/project/policy',{method:'PATCH',body:{project:id,mode:'stepwise'}})).status,200);
    const first=await request(path+'/turns',{body:{message:'改',idempotencyKey:'first'}});
    assert.equal(first.status,202);
    const q=await latest('waiting_user');
    const qid=q.pending.questions[0].id;
    assert.equal((await request(path+'/turns',{body:{message:'改',idempotencyKey:'first'}})).body.runId,first.body.runId);
    assert.equal((await request('/api/v2/agent/questions/'+qid+'/answers',{body:{answers:[{id:'q1',selected:['外部用户']}]}})).status,422);
    await tick();
    assert.equal((await request('/api/v2/agent/questions/'+qid+'/answers',{body:{answers:[{id:'q1',selected:['负责人']}]}})).status,202);
    const a=await latest('waiting_approval');
    const aId=a.pending.approvals[0].id;
    assert.equal((await readProject(id)).clarify.summary,null);
    const r=await request('/api/v2/agent/approvals/'+aId,{body:{decision:'approved'}});
    assert.equal(r.status,202,JSON.stringify(r.body));
    const finished=await latest('completed');
    assert.equal(finished.run.id,first.body.runId);
    assert.equal(finished.run.usage.totalTokens,42);
    assert.equal(messages[1].at(-1).role,'tool');
    assert.equal(messages[2].at(-1).tool_call_id,'call_update_requirements');
    assert.equal(finished.project.clarify.summary.goal,'集中管理工作项');
    const response=await fetch(base+path+'/events?format=sse&after='+(finished.lastSeq-2));
    assert.equal(response.status,200);
    const reader=response.body.getReader();
    const decoder=new TextDecoder();
    let seen='';
    while(!seen.includes('event: run.ended')){const chunk=await reader.read();assert.equal(chunk.done,false);seen+=decoder.decode(chunk.value,{stream:true});}
    await reader.cancel();
    const artifactPath='/api/v2/project/artifacts/framework';
    const conflict=await request(artifactPath,{method:'PATCH',body:{project:id,expectedRev:-1,value:{modules:[{id:'core',name:'核心'}]}}});
    assert.equal(conflict.status,409);
    const rev=finished.project.delivery.versions.framework.rev;
    assert.equal((await request(artifactPath,{method:'PATCH',body:{project:id,expectedRev:rev,value:{modules:[{id:'core',name:'核心'}]}}})).status,200);
    const board='/api/v2/project/board';
    const {rev:old}=(await request(board+'?project='+id)).body;
    const invalid=await request(board,{method:'PATCH',body:{project:id,expectedRev:old,items:[{id:'t1',title:'规划',parent:'t2'},{id:'t2',title:'编码',dependsOn:['t1']}]}});
    assert.equal(invalid.status,422);
    assert.equal((await request(board,{method:'PATCH',body:{project:id,expectedRev:old,items:[{id:'t1',title:'规划',sprint:'第 1 周',type:'Story'}]}})).status,200);
    assert.equal((await request(board,{method:'PATCH',body:{project:id,expectedRev:old,items:[{id:'t1',title:'并发旧编辑'}]}})).status,409);
    const currentBoard=(await request(board+'?project='+id)).body;
    const tasks='/api/v2/project/artifacts/tasks';
    assert.equal((await request(tasks,{method:'PATCH',body:{project:id,expectedRev:currentBoard.rev,value:{tasks:[
      {id:'t1',release:'v1',acceptance:['完成验收']},{id:'t2',title:'编写用例',type:'Task',parent:'t1'}
    ]}}})).status,200);
    assert.equal((await readProject(id)).framework.tasks.find(t=>t.id==='t1').release,'v1');
    const updatedBoard=(await request(board+'?project='+id)).body;
    assert.equal((await request(tasks,{method:'PATCH',body:{project:id,expectedRev:updatedBoard.rev,value:{tasks:[{id:'t1',dependsOn:['t2']}]}}})).status,422);
    const latestDoc=await readProject(id);
    const restored=await request('/api/v2/project/history',{body:{project:id,rev:finished.project.delivery.rev,expectedRev:latestDoc.delivery.rev}});
    assert.equal(restored.status,200,JSON.stringify(restored.body));
    assert.equal(restored.body.clarify.summary.goal,'集中管理工作项');
    assert.ok(restored.body.delivery.rev>latestDoc.delivery.rev);
  }finally{
    globalThis.fetch=original;
    if(priorKey===undefined)delete process.env.DEEPSEEK_API_KEY;else process.env.DEEPSEEK_API_KEY=priorKey;
    server.closeAllConnections();await new Promise(r=>server.close(r));
  }
});

test('创建想法会话后可以通过工具转入项目，旧会话变为只读',async()=>{
  const original=globalThis.fetch, previous=process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY=fakeKey;
  process.env.PORT='0';
  globalThis.fetch=(url,opts)=>String(url).endsWith('/chat/completions')?
    modelStream(tool('transfer_idea_to_project',{name:'交付协作软件'})):original(url,opts);
  const server=startServer();
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port+'/api/v2/agent/threads';
  const post=(url,body)=>fetch(url,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  try{
    const made=await post(base,{kind:'idea',idea:'提高软件交付进度可见性'});
    assert.equal(made.status,201);
    const {thread,idea}=await made.json();
    await saveIdeaAnalysis(idea.id,{verdict:'viable',summary:'让发布进度可见',targetUsers:'软件团队',suggestedScope:['发布记录'],successSignals:['能追踪进度']});
    assert.equal((await post(base+'/'+thread.id+'/turns',{message:'转入项目'})).status,202);
    let snapshot;
    for(let i=0;i<100;i++){
      snapshot=await fetch(base+'/'+thread.id).then(r=>r.json());
      if(snapshot.run?.status==='completed')break;
      await tick();
    }
    assert.equal(snapshot.run.status,'completed');
    assert.equal(snapshot.thread.archived,true);
    assert.equal((await readProject(snapshot.idea.projectId)).project.name,'交付协作软件');
    assert.equal((await post(base+'/'+thread.id+'/turns',{message:'继续修改'})).status,409);
  }finally{
    globalThis.fetch=original;
    if(previous===undefined)delete process.env.DEEPSEEK_API_KEY;else process.env.DEEPSEEK_API_KEY=previous;
    server.closeAllConnections();await new Promise(r=>server.close(r));
  }
});

test('在输入框直接回答问题，复用同一运行且重试不会重复执行',async()=>{
  const project=await createProject({idea:'通过会话验证自由文本回复'});
  const env={DEEPSEEK_BASE:'http://127.0.0.1:1',DEEPSEEK_API_KEY:fakeKey,PORT:'0'};
  const prior=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  const old=globalThis.fetch;
  let calls=0;
  const answer='给团队负责人使用\n先做看板';
  globalThis.fetch=(url,opts)=>{
    if(String(url)!==env.DEEPSEEK_BASE+'/chat/completions')return old(url,opts);
    if(++calls===1)return modelStream(tool('ask_user',{questions:[{question:'主要为谁开发？',options:[{label:'团队负责人'},{label:'成员'}]}]}));
    const messages=JSON.parse(opts.body).messages;
    assert.equal(messages.at(-1).content,answer);
    assert.equal(messages.at(-2).tool_call_id,'call_ask_user');
    assert.equal(JSON.parse(messages.at(-2).content).data.via,'message');
    return modelStream(reply('会将负责人列为首要用户'));
  };
  const server=startServer();
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port+'/api/v2/agent/threads/t_'+project.project.id.slice(2);
  const turn=body=>fetch(url+'/turns',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
  async function snapshot(status,eventType){
    for(let i=0;i<180;i++){
      const data=await fetch(url).then(r=>r.json());
      if(data.run?.status===status&&data.events.at(-1)?.type===eventType)return data;
      await tick();
    }
    assert.fail('未取得状态 '+status);
  }
  try{
    const first=await turn({message:'完善想法'});
    assert.equal(first.status,202);
    const q=await snapshot('waiting_user','question.asked');
    const payload={questionId:q.pending.questions[0].id,message:answer,idempotencyKey:'answer-replay-fixture'};
    const sent=await turn(payload);
    assert.equal(sent.status,202);
    assert.equal((await sent.json()).runId,q.run.id);
    const done=await snapshot('completed','run.ended');
    assert.equal(done.run.id,q.run.id);
    assert.equal((await (await turn(payload)).json()).idempotent,true);
    assert.equal((await turn({...payload,idempotencyKey:'new-fixture'})).status,409);
    assert.equal(done.events.filter(e=>e.type==='user.message'&&e.data.text===answer).length,1);
    assert.equal(calls,2);
  } finally {
    globalThis.fetch=old;
    for(const [key,value] of Object.entries(prior))if(value===undefined)delete process.env[key];else process.env[key]=value;
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
});
