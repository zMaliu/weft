import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {once} from 'node:events';
import {api} from '../public/lib.js';
import {connectAgent} from '../public/agent.js';

test('短请求在读响应体时也受超时约束，只重试明确选择的读操作',async()=>{
  let gets=0,posts=0;
  const server=createServer((req,res)=>{
    if(req.method==='POST'){
      posts++;res.writeHead(503).end('{}');
    }else if(++gets===1){
      res.writeHead(200,{'Content-Type':'application/json'});
      res.write('{');
    }else res.writeHead(200).end('{"ready":true}');
  });
  server.listen(0,'127.0.0.1');
  await once(server,'listening');
  const url='http://127.0.0.1:'+server.address().port;
  try{
    assert.deepEqual(await api(url,{timeout:100,retryRead:true}),{ready:true});
    assert.equal(gets,2);
    await assert.rejects(api(url,{method:'POST',body:{},retryRead:true}),{status:503});
    assert.equal(posts,1);
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));}
});

test('退出智能体界面会立即取消读取，且不会打开事件流或重新渲染',async()=>{
  const restore=globalThis.fetch;
  let inputSignal,changes=0,errors=0;
  globalThis.fetch=(_url,{signal})=>{
    inputSignal=signal;
    return new Promise((_,reject)=>signal.addEventListener('abort',()=>reject(signal.reason),{once:true}));
  };
  try{
    const connection=connectAgent('p_12345678',{},{
      signal:new AbortController().signal,change:()=>changes++,progress:()=>{},error:()=>errors++,
    });
    await new Promise(r=>setImmediate(r));
    assert.ok(inputSignal);
    connection.close();
    await new Promise(r=>setImmediate(r));
    assert.equal(inputSignal.aborted,true);
    assert.equal(changes,0);
    assert.equal(errors,0);
  }finally{globalThis.fetch=restore;}
});
