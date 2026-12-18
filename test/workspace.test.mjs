// 工作区：项目 = 四阶段 ×（基准版 + 修改版）。测试用独立目录，不污染真实 data/。
import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, rm, readFile, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { dirname } from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'loom-ws-'));
process.env.LOOM_PROJECTS_DIR = dir;
const ws = await import('../src/workspace.mjs');

const IDEA = '做一个面向社区书店的会员借阅与到店取书小程序，支持会员卡与逾期提醒。';

function node1Draft() {
  return {
    idea: IDEA,
    clarifications: [],
    modules: [
      { id: 'MOD-11', level: 2, name: '会员卡', responsibility: '办卡与等级', outOfScope: ['不做储值'], estimate: 3 },
      { id: 'MOD-12', level: 2, name: '借阅与归还', responsibility: '借书还书与逾期计算', outOfScope: ['不做配送'], estimate: 5 },
    ],
    decisions: [{ id: 'ADR-001', question: '技术栈？', chosen: '单店单体', rationale: '先跑通', decidedBy: 'AI 初稿 · 待确认' }],
    mvpSlice: { version: 'v0.1', included: ['MOD-11', 'MOD-12'], deferred: [], rejectedCandidates: [] },
    openQuestions: [],
  };
}

test.after(async () => { await rm(dir, { recursive: true, force: true }); });

test('v2 工作区列表、文件读取和预览不暴露密钥文件或符号链接', async () => {
  const workspace = await import('../src/v2/workspace.mjs');
  const checkout = workspace.workspaceDirectory('p_sensitive');
  const root = dirname(checkout);
  await mkdir(join(checkout, 'src'), { recursive: true });
  await writeFile(join(checkout, '.env.production'), 'PRIVATE_VALUE=secret');
  await writeFile(join(checkout, 'private-key.pem'), 'private');
  await writeFile(join(checkout, 'src/app.mjs'), 'export const app = true;');
  await symlink(join(root, 'outside-secret.txt'), join(checkout, 'linked.txt'));
  await writeFile(join(root, 'outside-secret.txt'), 'outside');
  const listed = await workspace.listWorkspaceFiles('p_sensitive');
  assert.deepEqual(listed.files, ['src/app.mjs']);
  await assert.rejects(() => workspace.readWorkspaceFile('p_sensitive', '.env.production'), /文件不存在/);
  await assert.rejects(() => workspace.readWorkspaceFile('p_sensitive', 'linked.txt'), /文件不存在/);
  await rm(checkout, { recursive: true, force: true });
  await rm(join(root, 'outside-secret.txt'), { force: true });
});

test('创建项目：落在独立目录，四阶段默认未开始，阶段一可编辑', async () => {
  const doc = await ws.createDoc({ idea: IDEA, name: '书店借阅' });
  assert.match(doc.project.id, /^prj_[0-9a-f]{8}$/);
  assert.equal(doc.project.name, '书店借阅');
  assert.equal(doc.stages.node1.draft.idea, IDEA);
  assert.equal(doc.stages.node2.baseline, null);
  const payload = ws.projectPayload(doc);
  assert.equal(payload.stages.node1.unlocked, true);
  assert.equal(payload.stages.node2.unlocked, false);
  assert.equal(payload.stages.node1.status, 'draft');
  assert.equal(payload.stages.node1.draftGate, null, '空修改版不应给出虚假判据');
});

test('保存修改版：判据可算；提升后成为基准版并解锁下一阶段', async () => {
  const doc = await ws.createDoc({ idea: IDEA, name: '晋升测试' });
  await ws.saveDraft(doc, 'node1', node1Draft());
  const stage = ws.stagePayload(doc, 'node1');
  assert.equal(stage.status, 'draft');
  assert.equal(stage.draftGate.ok, true);
  assert.equal(stage.draftGate.passed, 5);
  await ws.promoteDraft(doc, 'node1');
  const after = ws.stagePayload(doc, 'node1');
  assert.equal(after.status, 'baseline');
  assert.equal(after.draft, null);
  assert.equal(after.gate.ok, true);
  assert.equal(ws.stagePayload(doc, 'node2').unlocked, true);
  assert.equal(after.history.length, 1);
});

test('放弃修改版：回到基准版，不丢基准', async () => {
  const doc = await ws.createDoc({ idea: IDEA, name: '放弃测试' });
  await ws.saveDraft(doc, 'node1', node1Draft());
  await ws.promoteDraft(doc, 'node1');
  await ws.saveDraft(doc, 'node1', { ...node1Draft(), idea: IDEA + '（改）' });
  await ws.discardDraft(doc, 'node1');
  const stage = ws.stagePayload(doc, 'node1');
  assert.equal(stage.status, 'baseline');
  assert.equal(stage.baseline.idea, IDEA);
});

test('v1 快照迁移：seed 的四份节点成为四关基准版', async () => {
  const seed = JSON.parse(await readFile(new URL('../data/seed-linli.json', import.meta.url), 'utf8'));
  const doc = ws.normalizeDoc(seed);
  assert.equal(doc.schemaVersion, 2);
  assert.equal(doc.project.id, 'prj_linli');
  assert.ok(doc.stages.node1.baseline.modules.length > 0);
  assert.ok(doc.stages.node4.baseline.tasks.length > 0);
  assert.equal(doc.stages.node1.draft, null);
  const payload = ws.projectPayload(doc);
  assert.equal(payload.stages.node1.gate.ok, true);
  assert.equal(payload.stages.node4.gate.ok, false);
});

test('主页投影：阶段状态与解锁只由基准版/修改版事实推导', async () => {
  const doc = await ws.createDoc({ idea: IDEA, name: '主页投影' });
  await ws.saveDraft(doc, 'node1', node1Draft());
  const home = ws.homePayload([doc]);
  assert.equal(home.projects.length, 1);
  assert.equal(home.projects[0].stages.node1.status, 'draft');
  assert.equal(home.projects[0].stages.node1.hasDraft, true);
  assert.equal(home.projects[0].stages.node2.unlocked, false);
  await ws.promoteDraft(doc, 'node1');
  const home2 = ws.homePayload([doc]);
  assert.equal(home2.projects[0].stages.node1.status, 'baseline');
  assert.equal(home2.projects[0].stages.node2.unlocked, true);
});
