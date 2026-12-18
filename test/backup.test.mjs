// Backup tests use a fixture tree and never copy the live data directory.
import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, stat, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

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
