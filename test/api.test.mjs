// HTTP 层契约测试：报告、图谱、追溯、门禁与错误约定。
// 测试用随机端口 + 真实快照，不依赖外部网络。
import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';

let server;
let base;
let workDir;

test.before(async () => {
  const { mkdtemp } = await import('node:fs/promises');
  const { tmpdir } = await import('node:os');
  const { join } = await import('node:path');
  workDir = await mkdtemp(join(tmpdir(), 'loom-api-'));
  process.env.LOOM_PROJECTS_DIR = workDir;
  process.env.PORT = '0';
  process.env.HOST = '127.0.0.1';
  const mod = await import('../server/index.mjs');
  server = mod.startServer();
  await new Promise((resolve) => {
    if (server.listening) return resolve();
    server.once('listening', resolve);
  });
  base = 'http://127.0.0.1:' + server.address().port;
});

test.after(async () => {
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  if (workDir) {
    const { rm } = await import('node:fs/promises');
    await rm(workDir, { recursive: true, force: true });
  }
});

const get = async (path) => {
  const res = await fetch(base + path);
  return { status: res.status, body: await res.json() };
};

test('健康检查不依赖任何外部服务', async () => {
  const { status, body } = await get('/healthz');
  const pkg=JSON.parse(await readFile(new URL('../package.json',import.meta.url),'utf8'));
  assert.equal(body.version,pkg.version);
  assert.equal(status, 200);
  assert.equal(body.ok, true);
  assert.equal(body.app, 'weft');
  assert.equal(typeof body.ai.configured, 'boolean');
});

test('工作台提供加载状态，前端资源使用当前发布版本的路径',async()=>{
  const {body:{version}}=await get('/healthz');
  const staticPath='/static/'+version+'/';
  for(const path of ['/','/index.html','/opening-workspace']){
    const page=await fetch(base+path);
    assert.equal(page.status,200);
    const html=await page.text();
    assert.ok(html.includes('src="'+staticPath+'boot.js"'));
    assert.ok(html.includes('href="'+staticPath+'style.css"'));
    assert.doesNotMatch(html,/\{\{WEFT_VERSION\}\}/);
    assert.match(html,/role="status">正在打开织序 Weft/);
    assert.equal(Number(page.headers.get('content-length')),Buffer.byteLength(html));
  }
  for(const [name,type] of [['boot.js','javascript'],['app.js','javascript'],['style.css','css'],['project.js','javascript']]){
    const asset=await fetch(base+staticPath+name);
    assert.equal(asset.status,200);
    assert.ok(asset.headers.get('content-type').includes(type));
    assert.equal((await asset.arrayBuffer()).byteLength,Number(asset.headers.get('content-length')));
  }
  assert.equal((await fetch(base+'/static/stale/app.js')).status,404);
  assert.equal((await fetch(base+staticPath+'missing.js')).status,404);
});

test('项目列表：种子与 AI 草稿都能被列出，且默认项目是基线快照', async () => {
  const { status, body } = await get('/api/projects');
  assert.equal(status, 200);
  assert.ok(Array.isArray(body.projects) && body.projects.length >= 1);
  assert.equal(body.default, 'prj_linli');
  const base0 = body.projects.find((p) => p.id === 'prj_linli');
  assert.equal(base0.source, 'seed');
  assert.equal(base0.gatesDone, 3);
  const ids = body.projects.map((p) => p.id);
  assert.equal(new Set(ids).size, ids.length, '项目列表不允许出现重复 id（同一项目的多份时间点快照只展示 LOOM_SEED 指定的那一份）');
});

test('报告：与 CLI 同源，四关 + 进度三口径 + 归因 + 图谱完整性齐全', async () => {
  const { status, body } = await get('/api/report?project=prj_linli');
  assert.equal(status, 200);
  assert.equal(body.stages.length, 4);
  assert.equal(body.stages[0].ok, true);
  assert.equal(body.stages[3].ok, false);
  assert.equal(body.progress.headline.naiveTaskPct, 52.9);
  assert.equal(body.progress.headline.completedWeightPct, 38.9);
  assert.equal(body.progress.headline.weightedPct, 75.5);
  assert.equal(body.attribution.rate < 0.95, true);
  assert.equal(body.integrity.ok, true);
  assert.equal(body.check.ok, false);
  assert.equal(body.meta.source, 'seed');
});

test('图谱：每条边都已算好，前端不需要二次推导', async () => {
  const { body } = await get('/api/graph?project=prj_linli');
  assert.ok(body.modules.length > 0);
  assert.ok(body.contracts.every((c) => Array.isArray(c.taskIds)));
  const mod23 = body.modules.find((m) => m.id === 'MOD-23');
  assert.ok(mod23.scenarioIds.includes('SC-006'));
  const api05 = body.contracts.find((c) => c.id === 'API-05');
  assert.ok(api05.taskIds.includes('T-106'));
  const ac011 = body.acceptances.find((a) => a.id === 'AC-011');
  assert.equal(ac011.covered, true);
});

test('追溯：任务既有上游（模块/契约）也有下游（证据/提交）', async () => {
  const { status, body } = await get('/api/trace?id=T-106');
  assert.equal(status, 200);
  assert.equal(body.kind, 'task');
  assert.ok(body.relations.some((r) => r.dir === 'up' && r.id === 'MOD-23'));
  assert.ok(body.relations.some((r) => r.dir === 'down' && r.kind === 'commit'));
});

test('追溯未知 ID 返回 404，而不是一个猜出来的结果', async () => {
  const { status } = await get('/api/trace?id=T-999');
  assert.equal(status, 404);
});

test('门禁接口：未通过返回 422，并带上具体失败的判据', async () => {
  const { status, body } = await get('/api/check?project=prj_linli');
  assert.equal(status, 422);
  assert.equal(body.ok, false);
  assert.ok(body.failedChecks.some((c) => c.id === 'N4-1'));
  assert.equal(body.integrityOk, true);
});

test('静态资源：首页返回 HTML，而不是 500（readFile 必须用 promises 版本）', async () => {
  const res = await fetch(base + '/');
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type') || '', /text\/html/);
  const html = await res.text();
  assert.match(html, /织序 Weft/);
  const css = await fetch(base + '/style.css');
  assert.equal(css.status, 200);
  assert.match(css.headers.get('content-type') || '', /text\/css/);
});

test('错误约定：未知接口与缺参数都是 JSON 错误，不是 HTML', async () => {
  const missing = await get('/api/trace');
  assert.equal(missing.status, 400);
  assert.equal(typeof missing.body.error, 'string');
  const unknown = await get('/api/nope');
  assert.equal(unknown.status, 404);
});
// ── v3 工作区接口 ─────────────────────────────────────────────────
const postJson = async (path, body) => {
  const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

test('v3 主页：空工作区返回空列表', async () => {
  const { status, body } = await get('/api/home');
  assert.equal(status, 200);
  assert.deepEqual(body.projects, []);
});

test('v3 全流程：创建 → 保存修改版 → 提升基准版 → 解锁下一阶段', async () => {
  const created = await postJson('/api/projects', { idea: '做一个社区书店的会员借阅与取书小程序', name: '书店借阅' });
  assert.equal(created.status, 201);
  const id = created.body.project.id;
  const one = await get('/api/project?id=' + id);
  assert.equal(one.status, 200);
  assert.equal(one.body.stages.node1.status, 'draft');
  assert.equal(one.body.stages.node2.unlocked, false);
  const draft = one.body.stages.node1.draft;
  draft.modules = [
    { id: 'MOD-11', level: 2, name: '会员卡', responsibility: '办卡与等级', outOfScope: ['不做储值'], estimate: 3 },
    { id: 'MOD-12', level: 2, name: '借阅', responsibility: '借还书', outOfScope: ['不做配送'], estimate: 5 },
  ];
  draft.decisions = [{ id: 'ADR-001', question: '技术栈？', chosen: '单体', rationale: '先跑通', decidedBy: 'AI 初稿 · 待确认' }];
  draft.mvpSlice = { version: 'v0.1', included: ['MOD-11', 'MOD-12'], deferred: [], rejectedCandidates: [] };
  const saved = await postJson('/api/project/draft', { project: id, node: 'node1', draft });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.stages.node1.draftGate.ok, true);
  const promoted = await postJson('/api/project/promote', { project: id, node: 'node1' });
  assert.equal(promoted.status, 200);
  assert.equal(promoted.body.stages.node1.status, 'baseline');
  assert.equal(promoted.body.stages.node2.unlocked, true);
  const home = await get('/api/home');
  assert.equal(home.body.projects.length, 1);
  assert.equal(home.body.projects[0].name, '书店借阅');
});

test('v3 精修：没有修改版时返回 409，而不是排队一个空任务', async () => {
  const created = await postJson('/api/projects', { idea: '做一个社区书店的会员借阅与取书小程序', name: '空精修' });
  const id = created.body.project.id;
  const res = await postJson('/api/project/refine', { project: id, node: 'node2' });
  assert.equal(res.status, 409);
});

test('v3 未知项目：404，而不是一个猜出来的结果', async () => {
  const { status } = await get('/api/project?id=prj_00000000');
  assert.equal(status, 404);
});
