import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,symlink,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runSnapshot,validCheckCommand} from '../src/v2/checks.mjs';
import {redactCheckOutput,writeCheckEvidence,projectChecks,checkLog} from '../src/v2/check-evidence.mjs';
import {applyCandidate} from '../src/v2/candidate.mjs';

test('检查只挂载过滤后的临时副本，联网安装禁用脚本，执行检查断网',async()=>{
  const source=await mkdtemp(join(tmpdir(),'weft-candidate-test-'));
  try{
    await mkdir(join(source,'src'));
    await writeFile(join(source,'src','main.js'),'console.log(1)');
    await writeFile(join(source,'.env.local'),'test only');
    await writeFile(join(source,'.npmrc'),'test settings');
    await writeFile(join(source,'package.json'),'{"dependencies":{"fixture":"1.0.0"}}');
    await symlink(join(source,'.env.local'),join(source,'src','alias'));
    await assert.rejects(applyCandidate(source,[{path:'src/alias',content:'no'}]),{status:422});
    await assert.rejects(applyCandidate(source,[{path:'.github/workflows/test.yml',content:'no'}]),{status:422});
    const calls=[];
    const check=await runSnapshot(source,{branch:'demo',commit:'a'.repeat(40),command:'npm test',invoke:async(bin,args)=>{
      if(args[0]!=='run')return;
      const root=args[args.indexOf('--mount')+1].split(',')[1].slice(4);
      assert.deepEqual((await readdir(root)).sort(),['package.json','src']);
      assert.deepEqual(await readdir(join(root,'src')),['main.js']);
      assert.equal(await readFile(join(root,'src','main.js'),'utf8'),'console.log(1)');
      calls.push(args);
      if(args.includes('none'))throw Object.assign(new Error('failed checks'),{code:1});
    }});
    assert.equal(check.status,'failed');
    assert.equal(check.exitCode,1);
    assert.equal(check.commit,'a'.repeat(40));
    assert.equal(calls.length,2);
    assert.ok(calls[0].includes('--ignore-scripts')&&calls[0].includes('bridge'));
    assert.ok(calls[1].includes('none')&&calls[1].includes('npm test'));
  }finally{await rm(source,{recursive:true,force:true});}
});

test('检查区分超时和执行错误，中文输出按字节截断且过滤凭据',async t=>{
  const source=await mkdtemp(join(tmpdir(),'weft-check-limits-'));
  t.after(()=>rm(source,{recursive:true,force:true}));
  const fixture='preview'+'x'.repeat(36);
  const raw='甲'.repeat(1300)+'\n/p/p_demo/'+fixture+'/\n/api/v2/project/workspace/preview/p_demo/'+fixture+'/\n' +
    'https://fixture:example-value@localhost/\nAuthorization: Basic sample-value\nCookie: session=sample-value\n结束';
  const invoke=failure=>async(_,args)=>{if(args[0]==='run')throw Object.assign(Error('fixture'),failure);};
  const timed=await runSnapshot(source,{command:'npm test',maxOutputBytes:1024,
    invoke:invoke({killed:true,signal:'SIGTERM',stdout:raw})});
  assert.equal(timed.status,'timeout');
  assert.equal(timed.timedOut,true);
  assert.equal(timed.truncated,true);
  assert.ok(Buffer.byteLength(timed.outputTail)<=1024);
  assert.ok(timed.outputTail.endsWith('结束'));
  assert.doesNotMatch(timed.outputTail,/�|sample-value|example-value|previewx{36}/);
  assert.doesNotMatch(JSON.stringify(timed),/"log":/);
  const unavailable=await runSnapshot(source,{command:'npm test',invoke:invoke({code:125})});
  assert.equal(unavailable.status,'error');
  assert.equal(unavailable.exitCode,125);
  assert.equal(validCheckCommand('echo /p/p_demo/'+fixture+'/'),false);
  assert.equal(validCheckCommand('npm test'),true);
  assert.equal(redactCheckOutput(redactCheckOutput(raw)),redactCheckOutput(raw));
});

test('检查日志设有 2 MiB 上限，项目重新关联后保留仓库隔离',async t=>{
  const root=await mkdtemp(join(tmpdir(),'weft-check-evidence-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const doc={project:{id:'p_demo'},github:{fullName:'owner/project'}};
  const check={id:'ck_aabbccdd',kind:'check',status:'passed',branch:'main',outputTail:'甲'.repeat(32000),
    log:'甲'.repeat(720000)+'\n结尾'};
  const row=await writeCheckEvidence(root,doc,check);
  assert.equal(row.truncated,true);
  assert.ok(Buffer.byteLength(row.outputTail)<=32768);
  const log=await checkLog(root,doc,check.id);
  assert.ok(Buffer.byteLength(log)<=2*1024*1024);
  assert.ok(log.endsWith('结尾'));
  assert.doesNotMatch(log,/�/);
  assert.deepEqual((await projectChecks(root,doc)).map(c=>c.id),[check.id]);
  doc.github.fullName='owner/newproject';
  assert.deepEqual(await projectChecks(root,doc),[]);
  assert.equal(await checkLog(root,doc,check.id),null);
});
