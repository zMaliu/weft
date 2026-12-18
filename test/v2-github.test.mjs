// GitHub 模块：用本地桩验证授权、建仓、同步，不访问真实 GitHub。
import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm, stat } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const stub = createServer((req, res) => {
  const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const auth = req.headers.authorization || '';
  if (!auth.startsWith('Bearer test-token')) return send(401, { message: 'Bad credentials' });
  if (req.url === '/user' && req.method === 'GET') return send(200, { login: 'tester', id: 7 });
  if (req.url === '/user/repos' && req.method === 'POST') {
    let raw = '';
    req.on('data', (c) => { raw += c; });
    req.on('end', () => {
      const body = JSON.parse(raw || '{}');
      send(201, { name: body.name, owner: { login: 'tester' }, html_url: 'https://github.com/tester/' + body.name, private: body.private, default_branch: 'main', created_at: '2026-01-01T00:00:00Z' });
    });
    return;
  }
  if (req.url === '/repos/tester/demo' && req.method === 'GET') {
    return send(200, { name: 'demo', owner: { login: 'tester' }, html_url: 'https://github.com/tester/demo', private: true, default_branch: 'main', created_at: '2026-01-01T00:00:00Z' });
  }
  if (req.url.startsWith('/repos/tester/demo/commits')) {
    return send(200, [{ sha: 'abcdef1234567890', commit: { message: 'feat: init\n\nbody', author: { name: 'tester', date: '2026-01-02T00:00:00Z' } }, html_url: 'https://github.com/tester/demo/commit/abc' }]);
  }
  if (req.url.startsWith('/repos/tester/demo/pulls')) return send(200, []);
  send(404, { message: 'Not Found' });
});

let base;
let dir;
let mod;

test.before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'loom-gh-'));
  await new Promise((resolve) => stub.listen(0, '127.0.0.1', resolve));
  base = 'http://127.0.0.1:' + stub.address().port;
  process.env.GITHUB_API_BASE = base;
  process.env.LOOM_V2_SETTINGS = join(dir, 'settings.json');
  process.env.GITHUB_TOKEN = 'test-token';
  mod = await import('../src/v2/github.mjs');
});

test.after(async () => {
  await new Promise((resolve) => stub.close(resolve));
  await rm(dir, { recursive: true, force: true });
});

test('仓库名从项目名生成合法 slug', () => {
  assert.equal(mod.repoNameFrom('Flower Shop v0.1'), 'flower-shop-v0.1');
  assert.equal(mod.repoNameFrom('花店'), 'weft-project');
  assert.equal(mod.repoNameFrom('', 'loom-abc'), 'loom-abc');
});

test('校验 token 并返回登录名', async () => {
  const viewer = await mod.verifyToken('test-token');
  assert.equal(viewer.login, 'tester');
  await assert.rejects(() => mod.verifyToken('bad'), (err) => err.status === 401);
});

test('保存 token 到本机文件（0600），状态不回传 token', async () => {
  const secret = await mod.webhookSecret();
  const saved = await mod.saveGithubToken('test-token');
  assert.equal(saved.login, 'tester');
  const raw = await readFile(process.env.LOOM_V2_SETTINGS, 'utf8');
  assert.match(raw, /test-token/);
  assert.match(raw, new RegExp(secret));
  const mode = (await stat(process.env.LOOM_V2_SETTINGS)).mode & 0o777;
  assert.equal(mode, 0o600);
  const status = await mod.githubStatus();
  assert.equal(status.connected, true);
  assert.equal(status.login, 'tester');
  assert.equal(JSON.stringify(status).includes('test-token'), false);
});

test('建仓与同步：提交/PR 归一化', async () => {
  const repo = await mod.createRepo({ name: 'demo', privateRepo: true, description: '测试' });
  assert.equal(repo.fullName, 'tester/demo');
  assert.equal(repo.url, 'https://github.com/tester/demo');
  const synced = await mod.syncRepo(repo);
  assert.equal(synced.commits.length, 1);
  assert.equal(synced.commits[0].sha, 'abcdef1');
  assert.equal(synced.commits[0].message, 'feat: init');
  assert.equal(synced.pulls.length, 0);
  assert.ok(synced.syncedAt);
});

test('断开后状态为未连接，再建仓报 400', async () => {
  await mod.clearGithubToken();
  delete process.env.GITHUB_TOKEN;
  const status = await mod.githubStatus();
  assert.equal(status.connected, false);
  await assert.rejects(() => mod.createRepo({ name: 'x' }), (err) => err.status === 400);
});
