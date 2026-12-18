import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {readFile,stat} from 'node:fs/promises';
import {join} from 'node:path';
import {startServer} from '../server/index.mjs';
import {AGENT_DIR,createProject,updateProject} from '../src/v2/store.mjs';
import {chat} from '../src/ai/client.mjs';
import {modelUsage,withModelScope,workspaceModelUsage} from '../server/model-usage.mjs';

const wait=()=>new Promise(resolve=>setTimeout(resolve,10));
const usage={prompt_tokens:3000,completion_tokens:1000,total_tokens:4000};
const sse=delta=>new Response('data: '+JSON.stringify({choices:[{delta,finish_reason:delta.tool_calls?'tool_calls':'stop'}],usage})+'\n\ndata: [DONE]\n\n');
const localModel='http://127.0.0.1:1';
const key='fixture-model-key-no-external-calls';

test('汇总项目和旧计数，按调用当时的价格估算，缺资料的调用显示未计价',async()=>{
  const doc=await createProject({idea:'验证全工作台汇总及费用计算',name:'费用测试项目'});
  const scope=doc.project.id;
  const {day}=await modelUsage(scope);
  await updateProject(scope,p=>{p.usage={day,tokens:900,limit:10000};});
  const env={DEEPSEEK_BASE:localModel,DEEPSEEK_API_KEY:key,DEEPSEEK_MODEL:'usage-fixture',
    LOOM_MODEL_PRICE_MODEL:'usage-fixture',LOOM_MODEL_PRICE_CURRENCY:'USD',LOOM_MODEL_PRICE_INPUT:'2',
    LOOM_MODEL_PRICE_OUTPUT:'4',LOOM_MODEL_PRICE_CACHED_INPUT:'0.5'};
  const prior=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  const original=globalThis.fetch;
  let round=0;
  globalThis.fetch=(url,opts)=>String(url)===localModel+'/chat/completions'?
    Promise.resolve(Response.json({choices:[{message:{content:'{}'}}],usage:++round===1?
      {...usage,prompt_cache_hit_tokens:2000,prompt_cache_miss_tokens:1000}:usage})):original(url,opts);
  try{
    const before=await workspaceModelUsage(7);
    await withModelScope(scope,()=>chat({messages:[]}));
    await withModelScope(scope,()=>chat({messages:[]}));
    process.env.LOOM_MODEL_PRICE_INPUT='10';
    const report=await workspaceModelUsage(7);
    assert.equal(report.days.length,7);
    assert.equal(report.days[0].totalTokens,before.days[0].totalTokens+8000);
    const project=report.scopes.find(s=>s.scope===scope);
    assert.equal(project.name,'费用测试项目');
    assert.equal(project.totalTokens,8900);
    assert.equal(project.legacyTokens,900);
    assert.deepEqual(project.cost,{pricedCalls:1,unpricedCalls:1,nanoByCurrency:{USD:7000000}});
  }finally{
    globalThis.fetch=original;
    for(const [name,value] of Object.entries(prior))if(value===undefined)delete process.env[name];else process.env[name]=value;
  }
});

test('同一 UTC 日不同项目共用全工作台额度，达到上限只允许先发起的一次调用',async()=>{
  const one=await createProject({idea:'用于测试全站额度的第一个项目'});
  const two=await createProject({idea:'用于测试全站额度的第二个项目'});
  const {days}=await workspaceModelUsage(7);
  const env={DEEPSEEK_BASE:localModel,DEEPSEEK_API_KEY:key,LOOM_WORKSPACE_DAILY_TOKENS:String(days[0].totalTokens+4)};
  const prior=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  const original=globalThis.fetch;
  let calls=0;
  globalThis.fetch=async(url,opts)=>{
    if(String(url)!==localModel+'/chat/completions')return original(url,opts);
    calls++;
    await wait();
    return Response.json({choices:[{message:{content:'{}'}}],usage:{prompt_tokens:2,completion_tokens:2,total_tokens:4}});
  };
  try{
    const results=await Promise.allSettled([one,two].map(p=>withModelScope(p.project.id,()=>chat({messages:[]}))));
    assert.equal(results[0].status,'fulfilled');
    assert.equal(results[1].reason.code,'MODEL_DAILY_LIMIT');
    assert.equal(calls,1);
    assert.equal((await workspaceModelUsage(7)).days[0].totalTokens,days[0].totalTokens+4);
  }finally{
    globalThis.fetch=original;
    for(const [name,value] of Object.entries(prior))if(value===undefined)delete process.env[name];else process.env[name]=value;
  }
});

test('统一计量会话、旧入口生成、工具子调用与校验重试，达到额度后保留运行',async()=>{
  const original=globalThis.fetch;
  const env={PORT:'0',DEEPSEEK_BASE:localModel,DEEPSEEK_API_KEY:key,LOOM_AGENT_DAILY_TOKENS:'12000'};
  const prior=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  let modelCalls=0,ideaAttempts=0;
  globalThis.fetch=(url,opts)=>{
    if(String(url)!==localModel+'/chat/completions')return original(url,opts);
    modelCalls++;
    const request=JSON.parse(opts.body);
    if(request.stream){
      const idea=(request.tools||[]).some(t=>t.function.name==='evaluate_idea');
      const used=request.messages.some(m=>m.role==='tool');
      return sse(idea&&!used?{tool_calls:[{index:0,id:'fixture-evaluate',function:{name:'evaluate_idea',arguments:'{}'}}]}:{content:'项目现状已核对'});
    }
    if(request.messages.some(m=>m.content?.includes('给团队制作交付进展网页'))){
      const content=++ideaAttempts===1?'invalid':JSON.stringify({verdict:'go',summary:'将交付状态集中展示',targetUsers:'开发团队',
        suggestedScope:['进度导航','清单','提醒'],notNow:['工时计费'],risks:['状态延期','数据过旧','同步滞后'],
        reasons:['需求明确','能够测试','范围清楚'],nextSteps:['确认目标','拆分接口','建立测试'],successSignals:['网页可打开','状态更新可见']});
      return Response.json({choices:[{message:{content}}],usage});
    }
    return Response.json({choices:[{message:{content:'{}'}}],usage});
  };
  const server=startServer();
  await once(server,'listening');
  const base='http://127.0.0.1:'+server.address().port;
  const api=async(path,body)=>{
    const response=await fetch(base+path,body?{method:'POST',body:JSON.stringify(body),headers:{'Content-Type':'application/json'}}:{});
    return {code:response.status,data:await response.json()};
  };
  async function until(path,predicate) {
    let last;
    for(let step=0;step<180;step++){
      const {data}=await api(path);
      last={status:data.run?.status||data.job?.status,types:data.events?.map(e=>e.type),total:data.run?.usage?.totalTokens,modelCalls,ideaAttempts};
      if(predicate(data))return data;
      await wait();
    }
    assert.fail('未取得预期的模型执行状态 '+JSON.stringify(last));
  }
  try{
    const root='/api/v2/agent/threads';
    const idea=(await api(root,{kind:'idea',idea:'给团队制作交付进展网页'})).data;
    const ideaRoute=root+'/'+idea.thread.id;
    const turn=await api(ideaRoute+'/turns',{message:'请分析这个想法'});
    assert.equal(turn.code,202);
    const paused=await until(ideaRoute,x=>x.run?.status==='paused_budget'&&x.events.at(-1)?.type==='run.paused');
    assert.equal(ideaAttempts,2);
    assert.equal(modelCalls,3);
    assert.equal(paused.run.usage.totalTokens,12000);
    assert.equal(paused.run.usage.calls,3);
    assert.equal(paused.run.error.code,'MODEL_DAILY_LIMIT');
    assert.equal(paused.modelUsage.today.sources.generation.totalTokens,8000);
    assert.equal(paused.modelUsage.today.sources.conversation.totalTokens,4000);
    assert.equal(paused.idea.analysis.verdict,'go');
    const job=(await api('/api/v2/ideas/analyze',{idea:idea.idea.id})).data.job;
    const failed=await until('/api/ai/jobs/'+job.id,x=>x.job?.status==='error');
    assert.match(failed.job.error.message,/已达上限/);
    assert.equal(modelCalls,3);
    const project=(await api(root,{kind:'project',idea:'创建隔离的交付项目预算'})).data;
    const projectRoute=root+'/'+project.thread.id;
    const id=project.project.project.id;
    assert.equal((await api(projectRoute+'/turns',{message:'核对项目状态'})).code,202);
    const complete=await until(projectRoute,x=>x.run?.status==='completed');
    assert.equal(complete.modelUsage.today.totalTokens,4000);
    assert.equal(complete.modelUsage.today.sources.conversation.calls,1);
    const onDisk=join(AGENT_DIR,'usage',id+'.json');
    const raw=await readFile(onDisk,'utf8');
    assert.equal(JSON.parse(raw).days[complete.modelUsage.day].totalTokens,4000);
    assert.equal((await stat(onDisk)).mode&0o777,0o600);
    assert.doesNotMatch(raw,/fixture-model-key|核对项目状态|给团队/);
    assert.equal((await api('/api/v2/settings/model-usage')).data.today.totalTokens,0);
  } finally {
    globalThis.fetch=original;
    for(const [key,value] of Object.entries(prior))if(value===undefined)delete process.env[key];else process.env[key]=value;
    server.closeAllConnections();
    await new Promise(resolve=>server.close(resolve));
  }
});

test('同一项目的模型请求串行结算，继承旧版今日累计并避免并发绕过额度',async()=>{
  const doc=await createProject({idea:'验证同一范围并发使用模型的额度'});
  const scope=doc.project.id;
  const {day}=await modelUsage(scope);
  await updateProject(scope,p=>{p.usage={day,tokens:7990,limit:8000};});
  const original=globalThis.fetch;
  const env={DEEPSEEK_BASE:localModel,DEEPSEEK_API_KEY:key,LOOM_AGENT_DAILY_TOKENS:'8000'};
  const prior=Object.fromEntries(Object.keys(env).map(k=>[k,process.env[k]]));
  Object.assign(process.env,env);
  let calls=0;
  globalThis.fetch=async(url,opts)=>{
    if(String(url)!==localModel+'/chat/completions')return original(url,opts);
    calls++;
    await wait();
    return Response.json({choices:[{message:{content:'{}'}}],usage:{prompt_tokens:10,completion_tokens:3}});
  };
  try {
    const call=source=>withModelScope(scope,()=>chat({messages:[],source}));
    const [first,second]=await Promise.allSettled([call('code'),call('review')]);
    assert.equal(first.status,'fulfilled');
    assert.equal(second.reason.code,'MODEL_DAILY_LIMIT');
    assert.equal(calls,1);
    const {today}=await modelUsage(scope);
    assert.equal(today.totalTokens,8003);
    assert.equal(today.sources.previous.totalTokens,7990);
    assert.equal(today.sources.code.totalTokens,13);
    assert.equal(today.unreportedCalls,0);
  } finally {
    globalThis.fetch=original;
    for(const [key,value] of Object.entries(prior))if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
});
