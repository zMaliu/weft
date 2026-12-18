// v4 API：创建 → 澄清保存 → 框架保存/确认 → 进度保存（AI 动作单独由 v2-ai 测试覆盖）
import test from 'node:test';
import './helpers/env.mjs';
import assert from 'node:assert/strict';
import { request as httpRequest } from 'node:http';
import { mkdtemp, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

let server;
let base;
let dir;

test.before(async () => {
  dir = await mkdtemp(join(tmpdir(), 'loom-v2-api-'));
  process.env.LOOM_V2_DATA_DIR = join(dir, 'projects');
  process.env.LOOM_V2_IDEA_DIR = join(dir, 'ideas');
  process.env.LOOM_V2_SETTINGS = join(dir, 'settings.json');
  process.env.LOOM_FS_ROOT = dir;
  delete process.env.GITHUB_TOKEN;
  process.env.PORT = '0';
  process.env.HOST = '127.0.0.1';
  const mod = await import('../server/index.mjs');
  server = mod.startServer();
  await new Promise((resolve) => { if (server.listening) return resolve(); server.once('listening', resolve); });
  base = 'http://127.0.0.1:' + server.address().port;
});

test.after(async () => {
  if (server) {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  }
  if (dir) await rm(dir, { recursive: true, force: true });
});

const get = async (path) => {
  const res = await fetch(base + path);
  return { status: res.status, body: await res.json() };
};
const post = async (path, body) => {
  const res = await fetch(base + path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
  return { status: res.status, body: await res.json() };
};

test('v4 主页为空 → 创建项目 → 读取项目', async () => {
  const empty = await get('/api/v2/home');
  assert.equal(empty.status, 200);
  assert.deepEqual(empty.body.projects, []);

  const created = await post('/api/v2/projects', { idea: '做一个社区花店的预订与自提小程序', name: '花店预订' });
  assert.equal(created.status, 201);
  const id = created.body.project.id;
  const one = await get('/api/v2/project?id=' + id);
  assert.equal(one.status, 200);
  assert.equal(one.body.project.step, 'clarify');
  assert.equal(one.body.clarify.status, 'asking');
});

test('v4 流程：澄清摘要 → 确认 → 框架保存/确认 → 进度保存', async () => {
  const created = await post('/api/v2/projects', { idea: '做一个自由摄影师的档期与选片工具' });
  const id = created.body.project.id;

  const summary = await post('/api/v2/clarify/save-summary', {
    project: id,
    summary: { users: '自由摄影师', goal: '管档期与选片', inScope: ['档期'], outOfScope: ['修图'], constraints: [], success: [] },
  });
  assert.equal(summary.status, 200);
  assert.equal(summary.body.clarify.summary.users, '自由摄影师');

  const confirmed = await post('/api/v2/clarify/confirm', { project: id });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.project.step, 'framework');

  const saved = await post('/api/v2/framework/save', {
    project: id,
    framework: {
      modules: [{ id: 'M1', name: '档期', responsibility: '维护拍摄档期' }],
      tech: [{ name: 'Node', why: '简单' }],
      interfaces: [{ name: '查询档期', module: 'M1', method: 'GET', path: '/slots' }],
      tasks: [{ title: '档期页', module: 'M1', status: 'todo' }],
    },
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.framework.tasks.length, 1);

  const frameworkConfirmed = await post('/api/v2/framework/confirm', { project: id });
  assert.equal(frameworkConfirmed.body.project.step, 'architecture');

  const architecture = await post('/api/v2/architecture/save', {
    project: id,
    architecture: {
      layers: [{ name: '界面', responsibility: '页面', folders: ['src/pages'] }],
      folders: [{ path: 'src/pages', purpose: '页面' }],
      decisions: [{ question: '存储？', choice: 'JSON', why: '先跑通' }],
    },
  });
  assert.equal(architecture.status, 200);

  const architectureConfirmed = await post('/api/v2/architecture/confirm', { project: id });
  assert.equal(architectureConfirmed.body.project.step, 'progress');

  const progress = await post('/api/v2/progress/save', {
    project: id,
    tasks: [{ ...saved.body.framework.tasks[0], status: 'blocked', blocker: '等设计稿' }],
  });
  assert.equal(progress.status, 200);
  assert.equal(progress.body.stats.blocked, 1);

  const home = await get('/api/v2/home');
  const listed = home.body.projects.find((p) => p.id === id);
  assert.deepEqual(listed.stats, progress.body.stats);
  assert.deepEqual(listed.stats, { modules: 1, tasks: 1, doing: 0, blocked: 1, done: 0 });
});

test('v4 未知项目：404', async () => {
  const res = await get('/api/v2/project?id=p_00000000');
  assert.equal(res.status, 404);
});

test('v5 想法验证：创建 → 未分析不能转入；设置默认未连接 GitHub', async () => {
  const created = await post('/api/v2/ideas', { idea: '做一个帮小区邻居团购的小程序', name: '邻里团购' });
  assert.equal(created.status, 201);
  const id = created.body.idea.id;
  const one = await get('/api/v2/idea?id=' + id);
  assert.equal(one.status, 200);
  assert.equal(one.body.analysis, null);

  const transfer = await post('/api/v2/ideas/transfer', { idea: id });
  assert.equal(transfer.status, 409);

  const settings = await get('/api/v2/settings');
  assert.equal(settings.status, 200);
  assert.equal(settings.body.github.connected, false);

  const gh = await post('/api/v2/project/github/create', { project: 'p_00000000' });
  assert.equal(gh.status, 404);
});

test('v5 代码分析：没有关联 GitHub 的项目返回 400', async () => {
  const created = await post('/api/v2/projects', { idea: '一个没有 GitHub 关联的测试项目想法' });
  const res = await post('/api/v2/project/analyze-repo', { project: created.body.project.id });
  assert.equal(res.status, 400);
});

test('团队面板：保存成员并回读', async () => {
  const created = await post('/api/v2/projects', { idea: '一个用于团队面板测试的小项目想法' });
  const id = created.body.project.id;
  const saved = await post('/api/v2/project/team', {
    project: id,
    members: [{ name: '小林', role: '后端', modules: ['订单'] }, { name: '阿青', role: '前端', modules: ['页面'] }],
  });
  assert.equal(saved.status, 200);
  assert.equal(saved.body.team.members.length, 2);
  const one = await get('/api/v2/project?id=' + id);
  assert.equal(one.body.team.members[0].name, '小林');
});

test('场景说明与任务预览：人工保存/应用', async () => {
  const created = await post('/api/v2/projects', { idea: '一个用于场景与任务预览测试的小项目想法' });
  const id = created.body.project.id;
  const team = await post('/api/v2/project/team', {
    project: id,
    description: '负责人：阿周（后端），成员：小林（前端）',
    members: [{ name: '阿周', role: '后端', modules: [] }],
  });
  assert.equal(team.status, 200);
  assert.match(team.body.team.description, /阿周/);

  const scenarios = await post('/api/v2/project/scenarios/save', {
    project: id,
    scenarios: [{ title: '登录注册', description: '用户注册并登录', priority: 'P0' }, { title: '发评论', description: '登录后发表评论', priority: 'P1' }],
  });
  assert.equal(scenarios.status, 200);
  assert.equal(scenarios.body.scenarios.length, 2);

  const applied = await post('/api/v2/project/plan-tasks/apply', {
    project: id,
    tasks: [{ title: '登录接口', module: 'M1', assignee: '阿周', branch: 'feat/login', estimate: 3 }],
  });
  assert.equal(applied.status, 200);
  assert.equal(applied.body.framework.tasks.length, 1);
  assert.equal(applied.body.framework.tasks[0].branch, 'feat/login');

  const discarded = await post('/api/v2/project/plan-tasks/discard', { project: id });
  assert.equal(discarded.status, 200);
  assert.equal(discarded.body.taskPlanDraft, null);
});

test('团队复核员与技术约束保存', async () => {
  const created = await post('/api/v2/projects', { idea: '一个用于复核员与技术约束测试的小项目想法' });
  const id = created.body.project.id;
  const bad = await post('/api/v2/project/team', {
    project: id,
    reviewer: '不在团队',
    members: [{ name: '阿周', role: '后端', modules: [] }],
  });
  assert.equal(bad.status, 400);
  const team = await post('/api/v2/project/team', {
    project: id,
    description: '复核员：阿周（后端）',
    reviewer: '阿周',
    members: [{ name: '阿周', role: '后端', modules: [] }],
  });
  assert.equal(team.status, 200);
  assert.equal(team.body.team.reviewer, '阿周');
  const constraints = await post('/api/v2/project/constraints', { project: id, techConstraints: '必须 Node.js + PostgreSQL' });
  assert.equal(constraints.status, 200);
  assert.match(constraints.body.techConstraints, /PostgreSQL/);
  const one = await get('/api/v2/project?id=' + id);
  assert.equal(one.body.techConstraints, '必须 Node.js + PostgreSQL');
});

test('场景 AI 建议默认追加，不覆盖已有场景', async () => {
  const created = await post('/api/v2/projects', { idea: '一个用于场景追加测试的小项目想法' });
  const id = created.body.project.id;
  await post('/api/v2/project/scenarios/save', {
    project: id,
    scenarios: [{ title: '登录注册', description: '已有场景', priority: 'P0' }],
  });
  const applied = await post('/api/v2/project/scenarios/apply', {
    project: id,
    scenarios: [
      { title: '登录注册', description: '重复标题应跳过', priority: 'P0' },
      { title: '发评论', description: '新增场景', priority: 'P1' },
    ],
  });
  assert.equal(applied.status, 200);
  assert.deepEqual(applied.body.scenarios.map((s) => s.title), ['登录注册', '发评论']);
  const team = await post('/api/v2/project/team', {
    project: id,
    owner: '阿周',
    reviewer: '阿周',
    members: [{ name: '阿周', role: '负责人', modules: [] }],
  });
  assert.equal(team.status, 200);
  assert.equal(team.body.team.owner, '阿周');
});

test('想法可编辑，并保存问答', async () => {
  const created = await post('/api/v2/ideas', { idea: '一个用于想法追问测试的简单工具' });
  const id = created.body.idea.id;
  const editRes = await fetch(base + '/api/v2/ideas', {
    method: 'PATCH',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ idea: id, ideaText: '一个用于想法追问测试的简单工具，先记录再提醒', name: '追问测试' }),
  });
  const edited = { status: editRes.status, body: await editRes.json() };
  assert.equal(edited.status, 200);
  assert.match(edited.body.idea.idea, /先记录再提醒/);
  const answers = await post('/api/v2/ideas/answers', {
    idea: id,
    round: 1,
    answers: [{ question: '谁会使用？', answer: '需要提醒的人' }],
  });
  assert.equal(answers.status, 200);
  assert.equal(answers.body.qa[0].answers[0].answer, '需要提醒的人');
  const one = await get('/api/v2/idea?id=' + id);
  assert.equal(one.body.idea.qa.length, 1);
});

test('初版代码浏览：没有框架时返回 404', async () => {
  const created = await post('/api/v2/projects', { idea: '一个用于代码浏览测试的小项目想法' });
  const id = created.body.project.id;
  const files = await get('/api/v2/project/scaffold/files?id=' + id);
  assert.equal(files.status, 404);
});

test('本地目录选择：mkdir + list', async () => {
  const target = join(dir, 'workspace-demo');
  const made = await post('/api/v2/fs/mkdir', { path: target });
  assert.equal(made.status, 200);
  assert.equal(made.body.path, await realpath(target));
  const listed = await get('/api/v2/fs/list?path=' + encodeURIComponent(dir));
  assert.equal(listed.status, 200);
  assert.ok(listed.body.dirs.some((d) => d.name === 'workspace-demo'));
});

test('CSRF：无来源且无标记拒绝，带标记允许', async () => {
  const rawFetch = globalThis.__weftTestRawFetch;
  const without = await rawFetch(base + '/api/v2/projects', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ idea: '无 csrf 的项目创建请求' }) });
  assert.equal(without.status, 403);
  const withHeader = await rawFetch(base + '/api/v2/projects', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Weft-CSRF': '1' }, body: JSON.stringify({ idea: '带 csrf 的项目创建请求' }) });
  assert.equal(withHeader.status, 201);
});

test('请求体过大返回 413', async () => {
  const rawFetch = globalThis.__weftTestRawFetch;
  const body = JSON.stringify({ project: 'p_invalid', payload: 'x'.repeat(8 * 1024 * 1024 + 10) });
  const response = await rawFetch(base + '/api/v2/project/agent', {
    method: 'POST', headers: { 'Content-Type': 'application/json', 'X-Weft-CSRF': '1' }, body,
  });
  assert.equal(response.status, 413);
});

test('分块写请求被拒绝，必须提供 Content-Length', async () => {
  const responseStatus = await new Promise((resolve, reject) => {
    const req = httpRequest(new URL('/api/v2/projects', base), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'Transfer-Encoding': 'chunked', 'X-Weft-CSRF': '1' },
    }, (response) => {
      response.resume();
      response.on('end', () => resolve(response.statusCode));
    });
    req.on('error', reject);
    req.end(JSON.stringify({ idea: '拒绝没有长度声明的请求体' }));
  });
  assert.equal(responseStatus, 411);
});

test('OAuth 开启时 /p/ 可达，且新旧预览路由都拒绝写请求', async () => {
  const previous = Object.fromEntries(['LOOM_REQUIRE_GITHUB_OAUTH', 'LOOM_GITHUB_OAUTH_CLIENT_ID', 'LOOM_GITHUB_OAUTH_CLIENT_SECRET'].map((key) => [key, process.env[key]]));
  process.env.LOOM_REQUIRE_GITHUB_OAUTH = '1';
  process.env.LOOM_GITHUB_OAUTH_CLIENT_ID = 'test-client';
  process.env.LOOM_GITHUB_OAUTH_CLIENT_SECRET = 'test-secret';
  try {
    const token = 'a'.repeat(43);
    const path = '/p/p_preview/' + token + '/';
    const rawFetch = globalThis.__weftTestRawFetch;
    const preview = await rawFetch(base + path);
    assert.equal(preview.status, 404, '没有运行中的预览，应进入预览路由而不是 OAuth 登录拦截');
    const oldPath = '/api/v2/project/workspace/preview/p_preview/' + token + '/';
    for (const route of [path, oldPath]) {
      for (const method of ['POST','PUT','PATCH','DELETE']) {
        const response = await rawFetch(base + route, { method, headers: { 'Content-Type': 'application/json' }, body: '{}' });
        assert.equal(response.status,405);
      }
    }
  } finally {
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});

test('重新编辑已确认需求：下游重新待确认，保留任务与设计内容', async () => {
  const created = await post('/api/v2/projects', { idea: '开发一个项目验证与协作记录工具' });
  assert.equal(created.status, 201);
  const project = created.body.project.id;
  const write = (path, payload = {}) => post('/api/v2/' + path, { project, ...payload });
  await write('clarify/save-summary', { summary: { goal: '协作记录' } });
  await write('clarify/confirm');
  await write('framework/save', { framework: { modules: [{ id: 'M1', name: '记录' }], tasks: [{ id: 'T1', module: 'M1', title: '任务', status: 'done' }] } });
  await write('framework/confirm');
  await write('architecture/save', { architecture: { layers: [{ name: '服务', responsibility: '保存记录' }] } });
  await write('architecture/confirm');
  const reopened = await write('project/reopen-stage', { stage: 'clarify' });
  assert.equal(reopened.status, 200);
  assert.equal(reopened.body.project.step, 'clarify');
  assert.equal(reopened.body.clarify.status, 'ready');
  assert.equal(reopened.body.framework.status, 'draft');
  assert.equal(reopened.body.architecture.status, 'draft');
  assert.equal(reopened.body.framework.tasks[0].status, 'done');
  assert.equal(reopened.body.architecture.layers[0].name, '服务');
  assert.equal((await write('project/reopen-stage', { stage: 'clarify' })).status, 409);
  assert.equal((await write('project/reopen-stage', { stage: 'progress' })).status, 400);
  assert.equal((await get('/api/v2/project/workspace/preview?id=' + project)).status, 409);
});

test('任务优先级与验收标准支持手动编辑，刷新后保留', async () => {
  const created = await post('/api/v2/projects', { idea: '为开发团队提供发布验收工具' });
  const project = created.body.project.id;
  await post('/api/v2/framework/save', { project, framework: { modules: [{ id:'M1', name:'导出' }],
    tasks: [{ id:'T1', module:'M1', title:'导出 CSV' }] } });
  const path = '/api/v2/project/tasks';
  const result = await post(path, {project, tasks:[{id:'T1',priority:'P0',acceptance:['下载的 CSV 包含最近一周记录']}]});
  assert.equal(result.status, 200);
  const projectRead = await get('/api/v2/project?id=' + project);
  assert.equal(projectRead.body.framework.tasks[0].priority,'P0');
  assert.deepEqual(projectRead.body.framework.tasks[0].acceptance,['下载的 CSV 包含最近一周记录']);
  assert.equal((await post(path,{project,tasks:[{id:'T1',priority:'P9'}]})).status,400);
});
