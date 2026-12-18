import test from 'node:test';
import assert from 'node:assert/strict';
import {mkdtemp,mkdir,writeFile,readFile,symlink,readdir,rm} from 'node:fs/promises';
import {join} from 'node:path';
import {tmpdir} from 'node:os';
import {runSnapshot} from '../src/v2/checks.mjs';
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
