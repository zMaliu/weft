// v5 GitHub 端到端：设置 token → 项目架构确认自动建仓 → 同步提交（本地 GitHub 桩）
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repos = new Map();
let demoIssueState = 'open';
let demo2Missing = false;
let webhookRegistered = false;
const gh = createServer((req, res) => {
  const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (!(req.headers.authorization || '').startsWith('Bearer test-token')) return send(401, { message: 'Bad credentials' });
  if (req.url === '/user') return send(200, { login: 'tester', id: 7 });
  if (req.url.startsWith('/user/repos') && req.method === 'GET') {
    return send(200, [
      { full_name: 'tester/demo', name: 'demo', owner: { login: 'tester' }, description: '演示仓库', private: false, fork: false, archived: false, language: 'JavaScript', default_branch: 'main', updated_at: '2026-01-02T00:00:00Z', html_url: 'https://github.com/tester/demo' },
      { full_name: 'tester/demo2', name: 'demo2', owner: { login: 'tester' }, description: '第二个仓库', private: false, fork: false, archived: false, language: 'TypeScript', default_branch: 'main', updated_at: '2026-01-01T00:00:00Z', html_url: 'https://github.com/tester/demo2' },
    ]);
  }
  if (req.url === '/user/repos' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      repos.set(body.name, { name: body.name, owner: { login: 'tester' }, html_url: 'https://github.com/tester/' + body.name, private: body.private, default_branch: 'main', created_at: '2026-01-01T00:00:00Z' });
      send(201, repos.get(body.name));
    });
    return;
  }
  const contentReq = String(req.url).match(/^\/repos\/tester\/([^/?]+)\/contents\/(.+)/);
  if (contentReq) {
    if (req.method === 'GET') return send(200, { sha: 'abc123', content: 'old' });
    return send(200, { content: { html_url: 'https://github.com/tester/' + contentReq[1] + '/blob/main/' + contentReq[2] } });
  }
  if (String(req.url).match(/^\/repos\/tester\/([^/?]+)\/git\/ref\/heads\//)) return send(200, { object: { sha: 'base123' } });
  if (String(req.url).match(/^\/repos\/tester\/([^/?]+)\/git\/commits\//)) return send(200, { sha: 'base123', tree: { sha: 'basetree' } });
  if (String(req.url).match(/^\/repos\/tester\/([^/?]+)\/git\/trees/)) return send(201, { sha: 'newtree' });
  if (req.url.match(/^\/repos\/tester\/([^/?]+)\/git\/commits$/) && req.method === 'POST') return send(201, { sha: 'newcommit1234', html_url: 'https://github.com/tester/demo/commit/newcommit1234' });
  if (String(req.url).match(/^\/repos\/tester\/([^/?]+)\/git\/refs\/heads\//)) return send(200, { object: { sha: 'newcommit1234' } });
  if (String(req.url).match(/^\/repos\/tester\/([^/?]+)\/compare\//)) {
    return send(200, { status: 'ahead', ahead_by: 1, behind_by: 0, files: [{ filename: 'src/a.js', status: 'modified', additions: 3, deletions: 1, patch: '@@ -1 +1 @@\n-old\n+new' }], commits: [{ sha: 'abc1234', commit: { message: 'feat: x', author: { name: 'tester', date: '2026-01-02T00:00:00Z' } } }] });
  }
  if (String(req.url).match(/^\/repos\/tester\/([^/?]+)\/pulls\/\d+\/merge$/)) {
    let raw = '';
    req.on('data', (d) => { raw += d; });
    req.on('end', () => {
      const body = raw ? JSON.parse(raw) : {};
      send(200, { merged: true, sha: 'merge123', message: 'merged ' + (body.merge_method || '') });
    });
    return;
  }
  const hooks = String(req.url).match(/^\/repos\/tester\/([^/?]+)\/hooks/);
  if (hooks) {
    if (req.method === 'GET') return send(200, webhookRegistered ? [{ id: 99, config: { url: 'https://example.test/api/github/webhook' } }] : []);
    webhookRegistered = true;
    return send(201, { id: 99, config: { url: 'https://example.test/api/github/webhook' } });
  }
  const issues = String(req.url).match(/^\/repos\/tester\/([^/?]+)\/issues/);
  const issuesRepo = issues ? issues[1] : '';
  if (issues) {
    if (req.method === 'GET') return send(200, issuesRepo === 'demo2' ? [] : [{ number: 1, title: '初始化仓库', state: demoIssueState, html_url: 'https://github.com/tester/demo/issues/1', user: { login: 'tester' }, updated_at: '2026-01-02T00:00:00Z' }]);
    return send(201, { number: 10, title: '新 issue', html_url: 'https://github.com/tester/demo/issues/10' });
  }
  const lang = String(req.url).match(/^\/repos\/tester\/([^/?]+)\/languages/);
  if (lang) return send(200, { JavaScript: 1200, CSS: 300 });
  const contents = String(req.url).match(/^\/repos\/tester\/([^/?]+)\/contents/);
  if (contents) return send(200, [{ type: 'dir', path: 'src' }, { type: 'file', path: 'README.md' }]);
  const m = String(req.url).match(/^\/repos\/tester\/([^/?]+)(\/commits|\/pulls)?/);
  if (m && m[1] === 'demo2' && demo2Missing) return send(404, { message: 'Not Found' });
  if (m) {
    const repo = repos.get(m[1]) || { name: m[1], owner: { login: 'tester' }, html_url: 'https://github.com/tester/' + m[1], private: true, default_branch: 'main', created_at: '2026-01-01T00:00:00Z' };
    if (!m[2]) return send(200, { ...repo, description: '演示仓库' });
    if (m[2] === '/commits') return send(200, [{ sha: 'abcdef1234567890', commit: { message: 'feat: first', author: { name: 'tester', date: '2026-01-02T00:00:00Z' } }, html_url: 'https://github.com/tester/' + m[1] + '/commit/abc' }]);
    return send(200, []);
  }
  send(404, { message: 'Not Found' });
});

let ghBase;
let dir;
let server;
let base;

test.before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'loom-v5-gh-'));
  await new Promise((resolve) => gh.listen(0, '127.0.0.1', resolve));
  ghBase = 'http://127.0.0.1:' + gh.address().port;
  process.env.GITHUB_API_BASE = ghBase;
  process.env.LOOM_GITHUB_SYNC_DISABLE = '1';
  process.env.LOOM_V2_DATA_DIR = join(dir, 'projects');
  process.env.LOOM_V2_IDEA_DIR = join(dir, 'ideas');
  process.env.LOOM_V2_SETTINGS = join(dir, 'settings.json');
  process.env.PORT = '0';
  process.env.HOST = '127.0.0.1';
  delete process.env.GITHUB_TOKEN;
  const mod = await import('../server/index.mjs');
  server = mod.startServer();
  await new Promise((resolve) => { if (server.listening) return resolve(); server.once('listening', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;
});

test.after(async () => {
  if (server) { server.closeAllConnections?.(); await new Promise((resolve) => server.close(resolve)); }
  await new Promise((resolve) => gh.close(resolve));
  for (let i = 0; i < 5; i += 1) {
    try {
      await rm(dir, { recursive: true, force: true });
      break;
    } catch {
      await new Promise((resolve) => setTimeout(resolve, 200));
    }
  }
});

const post = async (p, b) => { const r = await fetch(base + p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) }); return { status: r.status, body: await r.json() }; };
const get = async (p) => { const r = await fetch(base + p); return { status: r.status, body: await r.json() }; };

test('GitHub 授权 → 架构确认自动建仓 → 同步提交', async () => {
  const settings = await get('/api/v2/settings');
  assert.equal(settings.body.github.connected, false);

  const connected = await post('/api/v2/settings/github', { token: 'test-token' });
  assert.equal(connected.status, 200);
  assert.equal(connected.body.github.login, 'tester');
  assert.equal(JSON.stringify(connected.body).includes('test-token'), false);

  const created = await post('/api/v2/projects', { idea: '做一个帮社区花店做预售与自提的小工具', name: '社区花店预售' });
  assert.equal(created.status, 201);
  const id = created.body.project.id;
  await post('/api/v2/clarify/save-summary', { project: id, summary: { users: '店主', goal: '预售', inScope: ['预售'], outOfScope: [], constraints: [], success: [] } });
  await post('/api/v2/clarify/confirm', { project: id });
  await post('/api/v2/framework/save', { project: id, framework: { modules: [{ id: 'M1', name: '预售', responsibility: '维护预售' }], tasks: [{ title: '预售页', module: 'M1' }] } });
  const fw = await post('/api/v2/framework/confirm', { project: id });
  assert.equal(fw.body.project.step, 'architecture');

  await post('/api/v2/architecture/save', { project: id, architecture: {
    layers: [{ name: '入口', responsibility: '页面', folders: ['src/pages'] }],
    folders: [{ path: 'src/pages', purpose: '页面' }],
    decisions: [{ question: '怎么存？', choice: 'JSON', why: '先跑通' }],
  } });
  const confirmed = await post('/api/v2/architecture/confirm', { project: id });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.project.step, 'progress');
  assert.ok(confirmed.body.github, '架构确认后应自动创建仓库');
  assert.match(confirmed.body.github.fullName, /^tester\//);

  const synced = await post('/api/v2/project/github/sync', { project: id });
  assert.equal(synced.status, 200);
  assert.equal(synced.body.github.commits.length, 1);
  assert.equal(synced.body.github.commits[0].message, 'feat: first');

  const project = await get('/api/v2/project?id=' + id);
  assert.equal(project.body.github.fullName, confirmed.body.github.fullName);
  assert.equal(project.body.architecture.layers.length, 1);
});

test('断开 GitHub 后不再建仓', async () => {
  const r = await fetch(base + '/api/v2/settings/github', { method: 'DELETE' });
  const body = await r.json();
  assert.equal(r.status, 200);
  assert.equal(body.github.connected, false);
  const status = await get('/api/v2/settings');
  assert.equal(status.body.github.connected, false);
});

test('GitHub 导入：单个仓库 → 项目在进度步骤；重复导入跳过；导入全部', async () => {
  const reconnect = await post('/api/v2/settings/github', { token: 'test-token' });
  assert.equal(reconnect.status, 200);
  const imported = await post('/api/v2/github/import', { repo: 'tester/demo' });
  assert.equal(imported.status, 201, JSON.stringify(imported.body));
  const id = imported.body.projectId;
  const project = await get('/api/v2/project?id=' + id);
  assert.equal(project.body.project.step, 'progress');
  assert.equal(project.body.project.origin.kind, 'github');
  assert.equal(project.body.github.fullName, 'tester/demo');
  assert.equal(project.body.framework.tech[0].name, 'JavaScript');
  assert.equal(project.body.architecture.folders[0].path, 'src');

  const again = await post('/api/v2/github/import', { repo: 'tester/demo' });
  assert.equal(again.status, 200);
  assert.equal(again.body.skipped, true);

  const repos = await get('/api/v2/github/repos');
  assert.equal(repos.body.connected, true);
  assert.ok(repos.body.repos.find((r) => r.fullName === 'tester/demo').projectId);

  const started = await post('/api/v2/github/import-all', {});
  assert.equal(started.status, 202);
  let result = null;
  for (let i = 0; i < 50; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    const job = await get('/api/ai/jobs/' + started.body.job.id);
    if (job.body.job.status !== 'running') { result = job.body.job; break; }
  }
  assert.equal(result.status, 'done');
  assert.ok(result.result.imported.some((x) => x.fullName === 'tester/demo2'));
  assert.ok(result.result.skipped.some((x) => x.fullName === 'tester/demo'));

  const syncStarted = await post('/api/v2/github/sync-all', {});
  assert.equal(syncStarted.status, 202);
  let syncResult = null;
  for (let i = 0; i < 60; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    const job = await get('/api/ai/jobs/' + syncStarted.body.job.id);
    if (job.body.job.status !== 'running') { syncResult = job.body.job; break; }
  }
  assert.equal(syncResult.status, 'done');
  assert.ok(syncResult.result.total >= 2);
  assert.ok(syncResult.result.updated >= 2);

  const githubState = await get('/api/v2/project/github?id=' + id);
  assert.equal(githubState.status, 200);
  assert.equal(githubState.body.github.fullName, 'tester/demo');
  assert.ok(githubState.body.sync);
  assert.equal(githubState.body.github.syncError, null);
});

test('任务自动更新：同步创建 issue 任务，issue 关闭后任务完成', async () => {
  const started = await post('/api/v2/github/sync-all', {});
  let result = null;
  for (let i = 0; i < 80; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    const job = await get('/api/ai/jobs/' + started.body.job.id);
    if (job.body.job.status !== 'running') { result = job.body.job; break; }
  }
  assert.equal(result.status, 'done');
  const imported = await post('/api/v2/github/import', { repo: 'tester/demo' });
  const id = (await get('/api/v2/github/repos')).body.repos.find((r) => r.fullName === 'tester/demo').projectId;
  const first = await get('/api/v2/project?id=' + id);
  assert.equal(first.body.framework.tasks.length, 1);
  assert.equal(first.body.framework.tasks[0].issue, 1);
  assert.equal(first.body.framework.tasks[0].status, 'todo');

  demoIssueState = 'closed';
  const again = await post('/api/v2/github/sync-all', {});
  for (let i = 0; i < 80; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    const job = await get('/api/ai/jobs/' + again.body.job.id);
    if (job.body.job.status !== 'running') break;
  }
  const after = await get('/api/v2/project?id=' + id);
  assert.equal(after.body.framework.tasks[0].status, 'done');
  assert.equal(after.body.github.webhookId, 99);
});

test('Webhook：HMAC 校验通过才触发同步', async () => {
  const gh = await import('../src/v2/github.mjs');
  const secret = await gh.webhookSecret();
  const { createHmac } = await import('node:crypto');
  const body = JSON.stringify({ repository: { full_name: 'tester/demo' }, action: 'ping' });
  const bad = await fetch(base + '/api/github/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': 'ping' }, body });
  assert.equal(bad.status, 401);
  const sig = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
  const good = await fetch(base + '/api/github/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': 'ping', 'X-Hub-Signature-256': sig }, body });
  assert.equal(good.status, 202);
});

test('仓库在 GitHub 删除后：纯导入项目自动从主工作区移除', async () => {
  const homeBefore = await get('/api/v2/home');
  const target = homeBefore.body.projects.find((p) => p.name === 'tester/demo2');
  assert.ok(target, 'demo2 应已导入');

  demo2Missing = true;
  const started = await post('/api/v2/github/sync-all', {});
  for (let i = 0; i < 80; i += 1) {
    await new Promise((r) => setTimeout(r, 100));
    const job = await get('/api/ai/jobs/' + started.body.job.id);
    if (job.body.job.status !== 'running') break;
  }
  const homeAfter = await get('/api/v2/home');
  assert.equal(homeAfter.body.projects.some((p) => p.id === target.id), false);
  const gone = await get('/api/v2/project?id=' + target.id);
  assert.equal(gone.status, 404);
});

test('新建项目：自动在 GitHub 建仓并推送 README', async () => {
  const created = await post('/api/v2/projects', { idea: '做一个从 Loom 新建并同步到 GitHub 的项目', name: '同步测试项目' });
  assert.equal(created.status, 201);
  assert.ok(created.body.github, JSON.stringify(created.body));
  const id = created.body.project.id;
  const project = await get('/api/v2/project?id=' + id);
  assert.equal(project.body.project.step, 'clarify');
  assert.equal(project.body.github.fullName, created.body.github.fullName);
});

test('提交文件与分支对比（Git Data / compare）', async () => {
  const gh = await import('../src/v2/github.mjs');
  await post('/api/v2/settings/github', { token: 'test-token' });
  const commit = await gh.commitFiles('tester/demo', [{ path: 'src/a.js', content: 'x' }], 'init', 'main');
  assert.equal(commit.sha, 'newcommit1234');
  assert.match(commit.url, /commit\/newcommit1234/);
  const compare = await gh.compareBranches('tester/demo', 'main', 'feat');
  assert.equal(compare.aheadBy, 1);
  assert.equal(compare.files[0].filename, 'src/a.js');
  assert.equal(compare.commits[0].message, 'feat: x');
  const merged = await gh.mergePullRequest('tester/demo', 12, 'merge');
  assert.equal(merged.merged, true);
  assert.match(merged.message, /merge/);
});