import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import {reviewContext} from '../src/v2/review-context.mjs';
import {reviewCode} from '../src/ai/v2.mjs';

test('审核差异清单仅列出实际发送的文本文件，隐藏凭据并标记不完整',()=>{
  const fixture=(filename,patch,rest={})=>({filename,patch,status:'modified',additions:1,deletions:0,...rest});
  const result=reviewContext([
    fixture('.env.test','+FIXTURE'),
    fixture('src/asset.bin',''),
    fixture('src/core.js','@@ -1 +1 @@\n+password=fixture-only'),
    fixture('src/extra.js','+ '+ 'x'.repeat(200)),
    fixture('src/hidden.js','+unsent'),
  ],165);
  assert.deepEqual(result.filenames,['src/core.js','src/extra.js']);
  assert.equal(result.diff.length,165);
  assert.doesNotMatch(result.diff,/fixture-only|src\/hidden|\.env\.test|asset\.bin/);
  assert.match(result.diff,/\[已隐藏\]/);
  assert.equal(result.partial,true);
  assert.equal(reviewContext([fixture('src/core.js','+visible')],100).partial,false);
  assert.equal(reviewContext([fixture('src/core.js','+visible',{truncated:true})],100).partial,true);
});

test('独立审核拒绝不在差异内的路径与未知模块，并使用关联任务验收标准重试',async()=>{
  const original=globalThis.fetch;
  const key=process.env.DEEPSEEK_API_KEY;
  process.env.DEEPSEEK_API_KEY='fixture-review-only';
  let calls=0;
  globalThis.fetch=async(_,options)=>{
    const {messages}=JSON.parse(options.body);
    const finding={severity:'minor',file:'src/actual.js',module:'M1',problem:'提示缺失',why:'用户无法理解结果',suggestion:'加入状态提示'};
    assert.match(messages[1].content,/负责人看到当前发布状态/);
    assert.match(messages[1].content,/只显示已确认的状态/);
    assert.match(messages[1].content,/可引用的差异文件/);
    if(++calls===1){finding.file='src/fiction.js';finding.module='虚构模块';}
    else {
      assert.match(messages.at(-1).content,/必须对应本次提供的差异文件/);
      assert.match(messages.at(-1).content,/须为已定义模块/);
    }
    return Response.json({choices:[{message:{content:JSON.stringify({review:{verdict:'needs_work',summary:'补齐状态提示',findings:[finding]}})}}]});
  };
  try{
    const result=await reviewCode({diff:'### src/actual.js\n+export const status = true;',
      framework:{modules:[{id:'M1',name:'发布'}]},filenames:['src/actual.js'],
      requirements:{goal:'负责人看到当前发布状态'},
      workItems:[{id:'T1',acceptance:['只显示已确认的状态']}]});
    assert.equal(calls,2);
    assert.deepEqual(result.review.findings.map(e=>[e.file,e.module]),[['src/actual.js','M1']]);
  }finally{
    globalThis.fetch=original;
    if(key===undefined)delete process.env.DEEPSEEK_API_KEY;else process.env.DEEPSEEK_API_KEY=key;
  }
});
