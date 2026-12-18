// 追溯与门禁总判定：任何实体都必须能向上问「为什么存在」、向下问「影响到谁」。
import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildReport } from '../src/report.mjs';
import { makeProject } from '../src/spec/model.mjs';
import { traceEntity, kindOf } from '../src/trace.mjs';

const loadSeed = async (name) => JSON.parse(await readFile(new URL('../data/' + name, import.meta.url), 'utf8'));
const loadProject = async (name) => makeProject(await loadSeed(name));

test('ID 归类覆盖四关全部实体与提交', () => {
  assert.equal(kindOf('MOD-23').kind, 'module');
  assert.equal(kindOf('SC-006').kind, 'scenario');
  assert.equal(kindOf('AC-011').kind, 'acceptance');
  assert.equal(kindOf('API-05').kind, 'contract');
  assert.equal(kindOf('T-106').kind, 'task');
  assert.equal(kindOf('EV-04').kind, 'evidence');
  assert.equal(kindOf('6b0d92a').kind, 'commit');
  assert.equal(kindOf('not-an-id'), null);
});

test('任务追溯：向上接模块与契约，向下接证据与提交', async () => {
  const t = traceEntity(await loadProject('seed-linli.json'), 'T-106');
  assert.equal(t.kind, 'task');
  const up = t.relations.filter((r) => r.dir === 'up');
  assert.ok(up.some((r) => r.id === 'MOD-23'), '任务必须能追到模块');
  assert.ok(up.some((r) => r.id === 'API-05'), '任务必须能追到契约');
  assert.ok(t.relations.some((r) => r.kind === 'evidence'));
  assert.ok(t.relations.some((r) => r.kind === 'commit'));
});

test('场景追溯：向下覆盖验收标准、契约、任务与证据', async () => {
  const t = traceEntity(await loadProject('seed-linli.json'), 'SC-006');
  const ids = t.relations.map((r) => r.id);
  for (const id of ['AC-011', 'AC-012', 'API-05', 'T-106', 'EV-04']) {
    assert.ok(ids.includes(id), 'SC-006 应能追到 ' + id);
  }
});

test('契约追溯：影响面能算到具体任务，而不是靠人回忆', async () => {
  const t = traceEntity(await loadProject('seed-linli.json'), 'API-05');
  const tasks = t.relations.filter((r) => r.kind === 'task').map((r) => r.id);
  assert.ok(tasks.includes('T-106'));
  assert.ok(tasks.includes('T-107'));
  assert.ok(tasks.includes('T-117'));
});

test('提交追溯：孤儿不进猜测，带 trailer 的提交能追到任务', async () => {
  const project = await loadProject('seed-linli.json');
  const t = traceEntity(project, '6b0d92a');
  assert.ok(t.relations.some((r) => r.id === 'T-106'));
  const orphan = traceEntity(project, '35c9a17');
  assert.ok(orphan, '孤儿提交仍应可追溯（它是事实，只是没归属）');
  assert.ok(!orphan.relations.some((r) => r.dir === 'up' && r.kind === 'task'), '孤儿不允许被猜成某个任务');
});

test('门禁总判定：四关通过但图谱悬空时，check 仍不通过', async () => {
  const seed = await loadSeed('seed-linli-done.json');
  seed.node3.contracts[0].scenarios.push('SC-999');
  const r = buildReport(seed);
  assert.equal(r.check.gatesOk, true);
  assert.equal(r.check.integrityOk, false);
  assert.equal(r.check.ok, false);
});

test('下游未开锁：上一关没过时，后续关被标记 locked', async () => {
  const seed = await loadSeed('seed-linli.json');
  seed.node1.modules = seed.node1.modules.map((m) => (m.level === 2 ? { ...m, outOfScope: [] } : m));
  const r = buildReport(seed);
  assert.equal(r.stages[0].ok, false);
  assert.equal(r.stages[1].locked, true);
  assert.equal(r.stages[3].locked, true);
});
