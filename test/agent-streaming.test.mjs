import test from 'node:test';
import assert from 'node:assert/strict';
import {once} from 'node:events';
import {startServer} from '../server/index.mjs';
import {agentModel} from '../server/agent/model.mjs';
import {createProject,readProject} from '../src/v2/store.mjs';

const frame=(delta,finish_reason=null)=>'data: '+JSON.stringify({choices:[{delta,finish_reason}]})+'\r\n\r\n';
const end='data: [DONE]\r\n\r\n';
const tool=(index,id,name,args)=>({index,id,type:'function',function:{name,arguments:args}});
const endpoint='http://127.0.0.1:1/chat/completions';
const encoder=new TextEncoder();
async function withModel(mock,callback){
  const original=globalThis.fetch;
  const previous={PORT:process.env.PORT,DEEPSEEK_BASE:process.env.DEEPSEEK_BASE,DEEPSEEK_API_KEY:process.env.DEEPSEEK_API_KEY};
  Object.assign(process.env,{PORT:'0',DEEPSEEK_BASE:'http://127.0.0.1:1',DEEPSEEK_API_KEY:'fixture-only'});
  globalThis.fetch=(url,opts)=>String(url)===endpoint?mock():original(url,opts);
  try{return await callback();}
  finally{
    globalThis.fetch=original;
    for(const [key,value] of Object.entries(previous))if(value===undefined)delete process.env[key];else process.env[key]=value;
  }
}

test('智能体流解析按工具索引排列，拒绝截断工具、不明结束原因和 SSE 错误',async()=>{
  const batch=frame({tool_calls:[tool(1,'second','get_project_state','{}'),tool(0,'first','get_artifact','{"artifact":')]})+
    frame({tool_calls:[{index:0,function:{arguments:'"requirements"}'}}]},'tool_calls')+end;
  const malformed=frame({tool_calls:[tool(0,'first','get_artifact','{"artifact":')]},'tool_calls')+end;
  const cases=[[batch,null],[malformed,/完整工具参数/],
    [frame({tool_calls:[tool(0,'first','get_project_state','{}')]})+end,/未完成/],
    [frame({content:'草稿'},'content_filter')+end,/未完成/],
    [frame({content:'草稿'},'stop'),/未完成/],['data: {"error":{}}\n\n'+end,/返回错误/]];
  for(const [stream,error] of cases){
    await withModel(()=>new Response(stream),async()=>{
      const request=agentModel({messages:[],tools:[],signal:new AbortController().signal});
      if(error)await assert.rejects(request,error);
      else assert.deepEqual((await request).message.tool_calls.map(c=>[c.id,JSON.parse(c.function.arguments)]),
        [['first',{artifact:'requirements'}],['second',{}]]);
    });
  }
});

test('执行时显示流式回复，分片凭据与推理不透传，最终文本只回放一次',async()=>{
  let stream;
  const model=()=>new Response(new ReadableStream({start(c){
    stream=c;
    c.enqueue(encoder.encode(frame({content:'已核对范围。',reasoning_content:'仅内部的模拟推理'})));
  }}));
  await withModel(model,async()=>{
    const doc=await createProject({idea:'验证智能体实时显示工作进度'});
    const server=startServer();
    await once(server,'listening');
    const route='http://127.0.0.1:'+server.address().port+'/api/v2/agent/threads/t_'+doc.project.id.slice(2);
    try{
      const snapshot=await fetch(route).then(r=>r.json());
      const connection=await fetch(route+'/events?format=sse&after='+snapshot.lastSeq,{signal:AbortSignal.timeout(4500)});
      const res=await fetch(route+'/turns',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'核对已有需求'})});
      assert.equal(res.status,202);
      const {runId}=await res.json();
      const reader=connection.body.getReader(),decoder=new TextDecoder();
      let observed='';
      const readUntil=async(pattern)=>{
        while(!pattern.test(observed)){
          const next=await reader.read();
          assert.equal(next.done,false);
          observed+=decoder.decode(next.value,{stream:true});
        }
      };
      await readUntil(/event: assistant\.delta\ndata: .*已核对范围/);
      assert.match(observed,new RegExp(runId));
      assert.doesNotMatch(observed,/仅内部/);
      const fake=['gh','p_','0123456789abcdefghijk'].join('');
      for(const part of ['。测试分片 gh','p_0123456789abcdefghijk',' 输出完成'])stream.enqueue(encoder.encode(frame({content:part})));
      await new Promise(r=>setTimeout(r,110));
      stream.enqueue(encoder.encode(frame({},'stop')+end));
      stream.close();
      await readUntil(/event: run\.ended/);
      await reader.cancel();
      assert.ok(!observed.includes(fake),'模拟凭据不得出现在 SSE');
      assert.doesNotMatch(observed,/测试分片 gh|仅内部/);
      const history=await fetch(route).then(r=>r.json());
      assert.equal(history.events.some(e=>e.type==='assistant.delta'),false);
      const replies=history.events.filter(e=>e.type==='assistant.message');
      assert.equal(replies.length,1);
      assert.equal(replies[0].data.text,'已核对范围。。测试分片 [已隐藏] 输出完成');
    }finally{
      server.closeAllConnections();
      await new Promise(r=>server.close(r));
    }
  });
});

test('工具批次存在不完整参数时，不会先执行有效的写操作',async()=>{
  const update=tool(0,'update','update_requirements','{"requirements":{"goal":"不得写入"}}');
  await withModel(()=>new Response(frame({tool_calls:[update,tool(1,'question','ask_user','{')]},'tool_calls')+end),async()=>{
    const doc=await createProject({idea:'用于验证模型截断时不修改需求'});
    const server=startServer();
    await once(server,'listening');
    const route='http://127.0.0.1:'+server.address().port+'/api/v2/agent/threads/t_'+doc.project.id.slice(2);
    try{
      const res=await fetch(route+'/turns',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({message:'更新测试需求'})});
      assert.equal(res.status,202);
      const connection=await fetch(route+'/events?format=sse',{signal:AbortSignal.timeout(4500)});
      const reader=connection.body.getReader(),decoder=new TextDecoder();
      let text='';
      while(!text.includes('event: run.ended')){
        const next=await reader.read();
        assert.equal(next.done,false);
        text+=decoder.decode(next.value,{stream:true});
      }
      await reader.cancel();
      const snapshot=await fetch(route).then(r=>r.json());
      assert.equal(snapshot.run.status,'failed');
      assert.equal(snapshot.events.some(e=>e.type==='tool.call'),false);
      assert.equal((await readProject(doc.project.id)).clarify.summary,null);
    }finally{
      server.closeAllConnections();
      await new Promise(r=>server.close(r));
    }
  });
});
