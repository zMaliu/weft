// Backup tests use a fixture tree and never copy the live data directory.
import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, readdir, rm, stat, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import {backupStatus,createDataBackup} from '../server/backup-scheduler.mjs';

test('备份脚本校验 SHA256、权限并拒绝仓库内输出目录', async () => {
  const root = await mkdtemp(join(tmpdir(), 'weft-backup-fixture-'));
  const source = join(root, 'source');
  const output = join(root, 'backup');
  await mkdir(join(source, 'apps/loom/data/v2/projects'), { recursive: true });
  await mkdir(join(source, 'apps/loom/data/v2/ideas'), { recursive: true });
  await mkdir(join(source, 'apps/loom/data/v2'), { recursive: true });
  await writeFile(join(source, 'apps/loom/data/v2/projects/p_fixture.json'), '{"project":{"id":"p_fixture"}}\n');
  await writeFile(join(source, 'apps/loom/data/v2/ideas/i_fixture.json'), '{"id":"i_fixture"}\n');
  await writeFile(join(source, 'apps/loom/data/v2/settings.json'), '{"github":{"token":"fake"}}\n', { mode: 0o600 });
  const script = resolve('scripts/backup-loom.mjs');
  const result = spawnSync(process.execPath, [script, '--out', output], { encoding: 'utf8', env: { ...process.env, WEFT_BACKUP_SOURCE: source } });
  assert.equal(result.status, 0, result.stderr);
  const manifest = JSON.parse(await readFile(join(output, 'manifest.json'), 'utf8'));
  assert.deepEqual(manifest.counts, { projects: 1, ideas: 1 });
  for (const entry of manifest.files) {
    const content = await readFile(join(output, entry.path));
    const { createHash } = await import('node:crypto');
    assert.equal(createHash('sha256').update(content).digest('hex'), entry.sha256);
  }
  assert.equal((await stat(output)).mode & 0o777, 0o700);
  assert.equal((await stat(join(output, 'data/v2/settings.json'))).mode & 0o777, 0o600);
  const rejected = spawnSync(process.execPath, [script, '--out', resolve('data/v2/agent')], { encoding: 'utf8', env: { ...process.env, WEFT_BACKUP_SOURCE: source } });
  assert.notEqual(rejected.status, 0);
  await rm(root, { recursive: true, force: true });
});

test('每日备份可重复确认、跳过秘密与链接并限制历史保留',async()=>{
  const root=await mkdtemp(join(tmpdir(),'weft-daily-backup-'));
  const src=await import('node:fs/promises').then(fs=>fs.realpath(root));
  const projects=join(src,'projects'),agent=join(src,'agent'),output=join(src,'backups');
  const restore=resolve('scripts/backup-restore-check.mjs');
  try{
    await mkdir(projects);
    await mkdir(join(agent,'events'),{recursive:true});
    await mkdir(join(agent,'usage'),{recursive:true});
    await writeFile(join(projects,'p_fixture.json'),'{"project":{"id":"p_fixture"}}\n');
    await writeFile(join(agent,'events','t_fixture.jsonl'),'{"type":"assistant.message"}\n');
    await writeFile(join(agent,'usage','p_fixture.json'),'{"days":{"2026-01-01":{"totalTokens":192}}}\n');
    await writeFile(join(src,'.env'),'FIXTURE_ONLY=1');
    await symlink(join(src,'.env'),join(projects,'link.json'));
    assert.equal(backupStatus().enabled,false);
    const locations=[['projects',projects],['agent',agent]];
    const first={locations,now:new Date('2026-01-01T00:00:00Z')};
    assert.deepEqual(await createDataBackup(output,first),{date:'2026-01-01',createdAt:first.now.toISOString(),files:3});
    assert.equal((await createDataBackup(output,{...first,now:new Date('2026-01-01T17:00:00Z')})).createdAt,first.now.toISOString());
    const path=join(output,'weft-data-2026-01-01');
    assert.equal((await stat(path)).mode&0o777,0o700);
    const manifest=JSON.parse(await readFile(join(path,'manifest.json'),'utf8'));
    assert.deepEqual(manifest.files.map(x=>x.path),['data/v2/agent/events/t_fixture.jsonl','data/v2/agent/usage/p_fixture.json','data/v2/projects/p_fixture.json']);
    const verified=spawnSync(process.execPath,[restore,path],{encoding:'utf8'});
    assert.equal(verified.status,0,verified.stderr);
    assert.match(verified.stdout,/restored_files=3/);
    await writeFile(join(agent,'events','t_fixture.jsonl'),'fixture-not-valid-json\n');
    await createDataBackup(output,{locations,now:new Date('2026-01-02T00:00:00Z')});
    const unreadable=spawnSync(process.execPath,[restore,join(output,'weft-data-2026-01-02')],{encoding:'utf8'});
    assert.notEqual(unreadable.status,0);
    assert.doesNotMatch(unreadable.stderr,/fixture-not-valid-json/);
    await createDataBackup(output,{locations,now:new Date('2026-01-15T00:00:00Z')});
    assert.deepEqual((await readdir(output)).sort(),['weft-data-2026-01-02','weft-data-2026-01-15']);
    const corrupt=join(output,'weft-data-2026-01-15','manifest.json');
    await writeFile(corrupt,JSON.stringify({files:[{path:'../../outside',size:0}]}));
    assert.notEqual(spawnSync(process.execPath,[restore,join(output,'weft-data-2026-01-15')]).status,0);
    await assert.rejects(createDataBackup(join(projects,'snapshots'),first),/独立/);
  }finally{await rm(src,{recursive:true,force:true});}
});
