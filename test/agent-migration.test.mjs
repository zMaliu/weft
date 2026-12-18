import test from 'node:test';
import assert from 'node:assert/strict';
import {execFile} from 'node:child_process';
import {promisify} from 'node:util';
import {mkdtemp,mkdir,readFile,writeFile,stat,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';

const exec=promisify(execFile);
test('迁移可试算、保留旧内容、可重复验证并按字节回滚',async()=>{
  const parent=await mkdtemp(join(tmpdir(),'weft-migration-test-'));
  const root=join(parent,'v2'),backup=join(parent,'backup');
  await mkdir(join(root,'projects'),{recursive:true});
  await mkdir(join(root,'ideas'),{recursive:true});
  const pid='p_12345678',iid='i_12345678';
  const project={schemaVersion:1,project:{id:pid,name:'测试项目',origin:{ideaId:iid}},team:{ownerLogin:'tester'},
    clarify:{status:'confirmed',summary:{goal:'团队协作'},qa:[{q:'谁使用？',a:'软件团队'}]},
    framework:{status:'confirmed',modules:[{id:'M1',name:'计划'}],interfaces:[{id:'I1',module:'M1'}],tasks:[{id:'T1',module:'M1'}]},
    architecture:{status:'confirmed',layers:[{name:'服务'}]},scaffold:{pr:7,status:'pr_open'},reviews:[{pr:7,status:'merged'}],
    scenarioDraft:{scenarios:[{id:'SC1'}]},extension:{value:true}};
  const filename=join(root,'projects',pid+'.json');
  const bytes=JSON.stringify(project)+'\n';
  await writeFile(filename,bytes);
  await writeFile(join(root,'ideas',iid+'.json'),JSON.stringify({id:iid,projectId:pid,name:'测试想法'}));
  await writeFile(join(root,'settings.json'),'{}',{mode:0o600});
  const run=async(...args)=>JSON.parse((await exec(process.execPath,['scripts/migrate-agent.mjs','--data-dir',root,...args])).stdout);
  try{
    const before=await stat(filename);
    const dry=await run('--dry-run');
    assert.equal(dry.threads,2);
    assert.equal((await stat(filename)).mtimeMs,before.mtimeMs);
    await assert.rejects(stat(join(root,'agent')),{code:'ENOENT'});
    const applied=await run('--apply','--verify','--backup-dir',backup);
    assert.equal(applied.baselines,1);
    assert.equal(applied.scaffoldFixed,1);
    const migrated=JSON.parse(await readFile(filename,'utf8'));
    assert.equal(migrated.schemaVersion,2);
    assert.equal(migrated.scaffold.status,'merged');
    assert.deepEqual(migrated.extension,project.extension);
    assert.deepEqual(migrated.clarify.qa,project.clarify.qa);
    assert.equal((await stat(join(backup,'data/v2/settings.json'))).mode&0o777,0o600);
    assert.equal((await run('--apply','--verify','--backup-dir',backup)).status,'already_migrated');
    const moved=await run('--rollback',backup);
    assert.equal(moved.restored,3);
    assert.equal(await readFile(filename,'utf8'),bytes);
    await assert.rejects(stat(join(root,'agent')),{code:'ENOENT'});
    assert.equal((await stat(join(moved.retained,'agent','migration.json'))).isFile(),true);
  }finally{await rm(parent,{recursive:true,force:true});}
});
