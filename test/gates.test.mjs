// 这份测试测的不是页面，是判据本身。
// 一个「判据系统」如果不能区分「通过」和「卡住」，它就只是个装饰。

import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import { buildReport } from '../src/report.mjs';

const loadSeed = async (name) =>
  JSON.parse(await readFile(new URL('../data/' + name, import.meta.url), 'utf8'));
const load = async (name) => buildReport(await loadSeed(name));

test('基线快照：前三关通过，停在第四关', async () => {
  const r = await load('seed-linli.json');
  assert.equal(r.stages[0].ok, true, '节点一应通过');
  assert.equal(r.stages[1].ok, true, '节点二应通过');
  assert.equal(r.stages[2].ok, true, '节点三应通过');
  assert.equal(r.stages[3].ok, false, '节点四应卡住');
  assert.equal(r.currentNode, 'node4');
});

test('基线快照：第四关卡在三件具体的事上，而不是一句「没做完」', async () => {
  const r = await load('seed-linli.json');
  assert.deepEqual(r.stages[3].failed.sort(), ['N4-1', 'N4-3', 'N4-4']);
});

test('决策落地后：四关全过', async () => {
  const r = await load('seed-linli-done.json');
  assert.equal(r.stages.every((s) => s.ok), true);
  assert.equal(r.currentNode, null);
  assert.equal(r.gatesDone, 4);
});

test('进度三口径：基线快照里「数任务」明显高于「完成工作量」', async () => {
  const r = await load('seed-linli.json');
  const h = r.progress.headline;
  assert.ok(h.naiveTaskPct > h.completedWeightPct + 8, '数任务会系统性高估');
  assert.ok(h.weightedPct >= h.completedWeightPct);
});

test('砍掉的任务不进分母，而是进范围变更记录', async () => {
  const r = await load('seed-linli-done.json');
  assert.equal(r.progress.excludedTasks.length, 1);
  assert.equal(r.progress.excludedTasks[0].id, 'T-112');
  assert.ok(r.progress.headline.weightedPct > 95, '移除后进度应接近完成');
});

test('归因：孤儿提交不被猜测，人工补链后计入', async () => {
  const base = await load('seed-linli.json');
  assert.equal(base.attribution.orphaned, 1);
  assert.ok(base.attribution.rate < 0.95);

  const done = await load('seed-linli-done.json');
  assert.equal(done.attribution.orphaned, 0);
  assert.equal(done.attribution.rate, 1);
});

test('图谱没有悬空引用', async () => {
  for (const name of ['seed-linli.json', 'seed-linli-done.json']) {
    const r = await load(name);
    assert.equal(r.integrity.ok, true, name + ' 存在悬空引用：' + r.integrity.errors.join('; '));
  }
});

test('每条判据都挂了具体证据，而不是只给结论', async () => {
  const r = await load('seed-linli.json');
  for (const s of r.stages) {
    for (const c of s.checks) {
      assert.ok(typeof c.detail === 'string' && c.detail.length > 0, c.id + ' 缺少可读的判定依据');
      assert.ok(Array.isArray(c.offenders), c.id + ' 缺少具体涉及项');
    }
  }
});

test('N4-5：证据缺少可核验来源时判红，并指向具体 EV', async () => {
  const seed = await loadSeed('seed-linli.json');
  const ev = seed.node4.evidence.find((e) => e.id === 'EV-04');
  delete ev.source;

  const r = buildReport(seed);
  const check = r.stages[3].checks.find((c) => c.id === 'N4-5');
  assert.equal(check.passed, false, '缺来源的证据必须让 N4-5 判红');
  assert.deepEqual(check.offenders, ['EV-04']);
  assert.ok(check.detail.includes('EV-04'), 'detail 应点出具体 EV');
  assert.ok(r.stages[3].failed.includes('N4-5'));
});

test('引用完整性：任务的 contractIds 悬空会报错', async () => {
  const seed = await loadSeed('seed-linli.json');
  seed.node4.tasks.find((t) => t.id === 'T-103').contractIds = ['API-99'];

  const r = buildReport(seed);
  assert.equal(r.integrity.ok, false, '悬空契约必须被 checkReferences 拦住');
  assert.ok(
    r.integrity.errors.includes('任务 T-103 指向不存在的契约 API-99'),
    '错误信息应能定位到任务与契约：' + r.integrity.errors.join('; '),
  );
});

test('N2-5：AI 提案未决策时判红，决策后通过', async () => {
  const { buildReport } = await import('../src/report.mjs');
  const seed = JSON.parse(await readFile(new URL('../data/seed-linli.json', import.meta.url), 'utf8'));
  const scenario = seed.node2.scenarios.find((s) => s.priority === 'P0');
  scenario.status = 'pending';
  scenario.origin = 'ai';
  let r = buildReport(seed);
  const node2 = r.stages[1];
  const check = node2.checks.find((c) => c.id === 'N2-5');
  assert.equal(check.passed, false);
  assert.deepEqual(check.offenders, [scenario.id]);

  scenario.status = 'accepted';
  r = buildReport(seed);
  assert.equal(r.stages[1].checks.find((c) => c.id === 'N2-5').passed, true);
});

test('不采纳的场景不参与判据：rejected 的 P0 场景可以没有 automated 验收标准', async () => {
  const { buildReport } = await import('../src/report.mjs');
  const seed = JSON.parse(await readFile(new URL('../data/seed-linli.json', import.meta.url), 'utf8'));
  const scenario = seed.node2.scenarios.find((s) => s.priority === 'P0');
  scenario.status = 'rejected';
  scenario.then = [{ id: 'AC-999', statement: '不采纳的场景不需要验收标准', verifiable: 'manual' }];
  const r = buildReport(seed);
  assert.equal(r.stages[1].checks.find((c) => c.id === 'N2-2').passed, true);
  assert.equal(r.stages[1].checks.find((c) => c.id === 'N2-5').passed, true);
});
