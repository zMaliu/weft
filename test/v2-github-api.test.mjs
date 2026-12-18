// v5 GitHub 端到端：设置 token → 项目架构确认自动建仓 → 同步提交（本地 GitHub 桩）
import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { mkdtemp, rename, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const repos = new Map();
let demoIssueState = 'open';
let demo2Missing = false;
let webhookRegistered = false;
let includeCollaborator = true;
let holdRoster;
let reviewCheck = 'success';
let reviewHead = 'a'.repeat(40);
let reviewBase = 'b'.repeat(40);
let moveBaseDuringCheck = false;
let includeAutomaticFixture = false;
let reviewVerdict='needs_work';
let reviewState='open';
let mergedHead,reportedMerge='',refuseMerge=false,mergeCalls=0,onMerge,prReadUnavailable=false;
const mergeSha='f'.repeat(40);
let externalIssueState='open',beforeIssueDetail;
const externalIssue={number:21,state:'open',title:'接入交付日报',body:'显示当天已完成的任务'};
const recoveryHead='e'.repeat(40);
const gh = createServer((req, res) => {
  const send = (code, body) => { res.writeHead(code, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  if (!(req.headers.authorization || '').startsWith('Bearer test-token')) return send(401, { message: 'Bad credentials' });
  if (req.url === '/user') return send(200, { login: 'tester', id: 7 });
  if (/^\/repos\/tester\/[^/]+\/collaborators\?/.test(req.url)) {
    if(holdRoster&&req.url.startsWith('/repos/tester/slow-roster/')){
      holdRoster.calls++;
      return holdRoster.ready.then(()=>send(200,[{login:'tester',id:7},{login:'colleague',id:8}]));
    }
    return send(200, [{ login: 'tester', id: 7 }, ...(includeCollaborator ? [{ login: 'colleague', id: 8 }] : [])]);
  }
  if (req.url === '/repos/tester/review-demo/pulls/7') {
    if(prReadUnavailable)return send(503,{message:'PR temporarily unavailable'});
    return send(200, { number: 7, state: reportedMerge?'closed':reviewState, title: '更新测试', changed_files: 1,
      merged:Boolean(reportedMerge),merge_commit_sha:reportedMerge,
      head: { ref: 'feature', sha: reviewHead }, base: { ref: 'main', sha: reviewBase } });
  }
  const url=new URL(req.url,'http://127.0.0.1');
  if(url.pathname==='/repos/tester/review-demo/pulls'&&url.searchParams.has('head')){
    assert.equal(url.searchParams.get('base'),'main');
    assert.equal(url.searchParams.get('head'),'tester:weft/task-T3');
    return send(200,[{number:8,head:{ref:'weft/task-T3',repo:{full_name:'another/review-demo'}},base:{ref:'main'}},
      {number:9,head:{ref:'weft/task-T3',repo:{full_name:'tester/review-demo'}},base:{ref:'main'}}]);
  }
  if(['/repos/tester/review-demo/pulls/8','/repos/tester/review-demo/pulls/9'].includes(url.pathname)){
    const number=Number(url.pathname.split('/').at(-1));
    return send(200,{number,state:'open',head:{ref:'weft/task-T3',sha:recoveryHead,
      repo:{full_name:(number===8?'another':'tester')+'/review-demo'}},base:{ref:'main',sha:reviewBase}});
  }
  if (req.url === '/repos/tester/review-demo/commits/' + reviewHead + '/check-runs?filter=latest&per_page=50') {
    if(moveBaseDuringCheck)reviewBase='d'.repeat(40);
    return send(200, { total_count: reviewCheck?1:0, check_runs: reviewCheck?[{ name: 'Tests', status: 'completed', conclusion: reviewCheck }]:[] });
  }
  if (req.url === '/repos/tester/review-demo/commits/' + reviewHead + '/status?per_page=50') {
    return send(200, { total_count: 0, statuses: [] });
  }
  if (req.url.startsWith('/repos/tester/review-demo/pulls/7/files?')) {
    return send(200, [{ filename: 'src/example.js', status: 'modified', additions: 1, deletions: 1, patch: '@@ -1 +1 @@\n-old\n+new' }]);
  }
  if (req.url.startsWith('/user/repos') && req.method === 'GET') {
    return send(200, [
      { full_name: 'tester/demo', name: 'demo', owner: { login: 'tester' }, description: '演示仓库', private: false, fork: false, archived: false, language: 'JavaScript', default_branch: 'main', updated_at: '2026-01-02T00:00:00Z', html_url: 'https://github.com/tester/demo' },
      { full_name: 'tester/demo2', name: 'demo2', owner: { login: 'tester' }, description: '第二个仓库', private: false, fork: false, archived: false, language: 'TypeScript', default_branch: 'main', updated_at: '2026-01-01T00:00:00Z', html_url: 'https://github.com/tester/demo2' },
      ...(includeAutomaticFixture?[{full_name:'tester/auto-fixture',name:'auto-fixture',owner:{login:'tester'},private:true,archived:false,default_branch:'main'}]:[]),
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
    req.on('end', async () => {
      const body = raw ? JSON.parse(raw) : {};
      if (req.url === '/repos/tester/review-demo/pulls/7/merge') {
        mergeCalls++;
        if (body.sha !== reviewHead) return send(409, { message: 'head changed' });
        if (refuseMerge) return send(405,{message:'Branch protection'});
        try{await onMerge?.();}catch{return send(500,{message:'Fixture could not set up failure'});}
        mergedHead = body.sha;
        return send(200,{merged:true,sha:mergeSha});
      }
      send(200, { merged: true, sha: 'merge123', message: 'merged ' + (body.merge_method || '') });
    });
    return;
  }
  const hooks = String(req.url).match(/^\/repos\/tester\/([^/?]+)\/hooks/);
  if (hooks) {
    if (req.method === 'GET') return send(200, webhookRegistered ? [{ id: 99, config: { url: 'https://loom.mlserver.us.ci/api/github/webhook' } }] : []);
    webhookRegistered = true;
    return send(201, { id: 99, config: { url: 'https://loom.mlserver.us.ci/api/github/webhook' } });
  }
  const issues = String(req.url).match(/^\/repos\/tester\/([^/?]+)\/issues/);
  const issuesRepo = issues ? issues[1] : '';
  if(issuesRepo==='review-demo'&&req.method==='GET'&&url.searchParams.get('sort')==='updated'&&url.searchParams.get('state')==='open'){
    if(url.searchParams.get('page')==='2')return send(200,[{...externalIssue,number:22,title:'第二页'}]);
    res.setHeader('Link','<http://127.0.0.1/unused?page=2>; rel="next"');
    return send(200,[externalIssue,{...externalIssue,number:20,pull_request:{}}]);
  }
  if(issuesRepo==='review-demo'&&req.method==='GET'&&url.pathname.endsWith('/21')){
    const done=()=>send(200,{...externalIssue,state:externalIssueState});
    if(beforeIssueDetail)return void beforeIssueDetail().then(done,()=>send(500,{}));
    return done();
  }
  if(issuesRepo==='review-demo'&&req.method==='GET'&&url.pathname.endsWith('/22'))return send(404,{message:'Not found'});
  if(issuesRepo==='review-demo'&&req.method==='GET'&&url.pathname.endsWith('/20'))return send(200,{...externalIssue,number:20,pull_request:{}});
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

  const confirmed = await post('/api/v2/framework/confirm', { project: id });
  assert.equal(confirmed.status, 200);
  assert.equal(confirmed.body.framework.status, 'confirmed');
  assert.equal(confirmed.body.project.step, 'progress');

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

  const afterSync = await get('/api/v2/project?id=' + id);
  assert.equal(afterSync.body.framework.status, 'confirmed');
  assert.equal(afterSync.body.github.webhookId, 99);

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

test('仓库定时同步默认不会导入新仓库，显式开启后仍可自动导入',async()=>{
  const {syncAll}=await import('../src/v2/sync.mjs');
  const old=process.env.LOOM_GITHUB_AUTO_IMPORT;
  includeAutomaticFixture=true;
  delete process.env.LOOM_GITHUB_AUTO_IMPORT;
  try{
    const hasFixture=async()=> (await get('/api/v2/home')).body.projects.some(p=>p.name==='tester/auto-fixture');
    const sync=await syncAll('timer');
    assert.ok(sync.updated>0);
    assert.equal(sync.imported,0);
    assert.equal(await hasFixture(),false);
    process.env.LOOM_GITHUB_AUTO_IMPORT='1';
    const discovery=await syncAll('timer');
    assert.equal(discovery.imported,1);
    assert.equal(await hasFixture(),true);
  }finally{
    if(old===undefined)delete process.env.LOOM_GITHUB_AUTO_IMPORT;else process.env.LOOM_GITHUB_AUTO_IMPORT=old;
    includeAutomaticFixture=false;
  }
});

test('改绑仓库保留项目工作项，但清除旧仓库的 Issue 编号',async()=>{
  const {createProject,updateProject}=await import('../src/v2/store.mjs');
  const started=await createProject({idea:'验证更换仓库时工作项保持独立'});
  const id=started.project.id;
  await updateProject(id,doc=>{
    doc.github={owner:'tester',repo:'original-issue-source'};
    doc.framework.modules=[{id:'M1',name:'交付'}];
    doc.framework.tasks=[{id:'T1',title:'完成复核',module:'M1',issue:21}];
  });
  const linked=await post('/api/v2/project/github/link',{project:id,repo:'tester/replacement-issue-source'});
  assert.equal(linked.status,200);
  assert.equal(linked.body.team.ownerLogin,'tester');
  assert.ok(linked.body.team.members.some(row=>row.login==='colleague'));
  const {body}=await get('/api/v2/project?id='+id);
  assert.equal(body.github.fullName,'tester/replacement-issue-source');
  assert.equal(body.framework.tasks[0].issue,0);
  assert.equal(body.framework.tasks[0].title,'完成复核');
  const {deleteProject}=await import('../src/v2/store.mjs');
  await deleteProject(id);
});

test('GitHub 首次预填协作者在后台进行，项目总览立即可读',async()=>{
  const {createProject,readProject,updateProject,deleteProject}=await import('../src/v2/store.mjs');
  const {project:{id}}=await createProject({idea:'验证缓慢的协作者同步不影响进入项目'});
  await updateProject(id,d=>{
    d.github={owner:'tester',repo:'slow-roster',syncedAt:new Date().toISOString()};
    d.team.ownerLogin='tester';
  });
  let release;
  holdRoster={calls:0,ready:new Promise(r=>{release=r;})};
  try{
    const response=await fetch(base+'/api/v2/project?id='+id,{signal:AbortSignal.timeout(3000)});
    assert.equal(response.status,200);
    assert.equal((await response.json()).team.githubSyncedAt,null);
    const next=await get('/api/v2/project?id='+id);
    assert.equal(next.status,200);
    for(let i=0;i<80&&!holdRoster.calls;i++)await new Promise(r=>setTimeout(r,20));
    assert.equal(holdRoster.calls,1);
    release();
    let team;
    for(let i=0;i<80;i++){
      team=(await readProject(id)).team;
      if(team.githubSyncedAt)break;
      await new Promise(r=>setTimeout(r,20));
    }
    assert.ok(team.githubSyncedAt);
    assert.deepEqual(team.members.map(row=>row.login),['tester','colleague']);
  }finally{
    release();
    holdRoster=null;
    await deleteProject(id);
  }
});

test('Webhook：ping 事件通过 HMAC 校验后正常忽略', async () => {
  const gh = await import('../src/v2/github.mjs');
  const secret = await gh.webhookSecret();
  const { createHmac } = await import('node:crypto');
  const body = JSON.stringify({ repository: { full_name: 'tester/demo' }, action: 'ping' });
  const bad = await fetch(base + '/api/github/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': 'ping' }, body });
  assert.equal(bad.status, 401);
  const sig = 'sha256=' + createHmac('sha256', secret).update(body).digest('hex');
  const good = await fetch(base + '/api/github/webhook', { method: 'POST', headers: { 'Content-Type': 'application/json', 'X-GitHub-Event': 'ping', 'X-Hub-Signature-256': sig }, body });
  assert.equal(good.status, 200);
});

test('仓库在 GitHub 删除后：含本地产物的导入项目保留并标记缺失', async () => {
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
  assert.equal(homeAfter.body.projects.some((p) => p.id === target.id), true);
  const retained = await get('/api/v2/project?id=' + target.id);
  assert.equal(retained.status, 200);
  assert.equal(retained.body.github.repoMissing, true);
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

test('GitHub OAuth、协作者按模块授权、负责人查看差异并决定合并', async () => {
  const savedFetch = globalThis.fetch;
  let nextTool,beforeReviewReply,reviewPrompt,agentModelCalls=0;
  const env = { LOOM_GITHUB_OAUTH_CLIENT_ID: 'test-client', LOOM_GITHUB_OAUTH_CLIENT_SECRET: 'test-secret', DEEPSEEK_API_KEY: 'test-ai-key' };
  const previous = Object.fromEntries(Object.keys(env).map((key) => [key, process.env[key]]));
  Object.assign(process.env, env);
  globalThis.fetch = async (url, options) => {
    if (String(url) === 'https://github.com/login/oauth/access_token') {
      return Response.json({ access_token: JSON.parse(options.body).code });
    }
    if (String(url) === 'https://api.github.com/user') {
      const login = options.headers.Authorization.split(' ').at(-1);
      return Response.json({ login, id: { tester: 7, colleague: 8, stranger: 9 }[login] });
    }
    if (String(url).endsWith('/chat/completions')) {
      if(JSON.parse(options.body).stream){
        agentModelCalls++;
        const delta=nextTool?{tool_calls:[{index:0,id:'fixture-merge',function:{name:'merge_pr',arguments:JSON.stringify(nextTool)}}]}:{content:'已记录负责人决定'};
        nextTool=null;
        return new Response('data: '+JSON.stringify({choices:[{delta,finish_reason:delta.tool_calls?'tool_calls':'stop'}]})+'\n\ndata: [DONE]\n\n');
      }
      reviewPrompt=JSON.parse(options.body).messages.find(message=>message.role==='user')?.content;
      await beforeReviewReply?.();
      const reply = { review: { verdict: reviewVerdict, summary: '已检查边界条件。', findings: reviewVerdict==='pass'?[]:[
        { severity: 'major', module: 'M1', file: 'src/example.js', line: 1, problem: '缺少错误处理', why: '调用方无法区分异常', suggestion: '返回明确的错误结果' },
      ] } };
      return Response.json({ choices: [{ message: { content: JSON.stringify(reply) } }] });
    }
    return savedFetch(url, options);
  };

  async function login(user) {
    const started = await fetch(base + '/api/v2/auth/github/start?next=%23%2Fp%2Fp_example', { redirect: 'manual' });
    assert.equal(started.status, 302);
    const state = new URL(started.headers.get('location')).searchParams.get('state');
    const cookie = started.headers.getSetCookie()[0].split(';')[0];
    assert.match(started.headers.getSetCookie()[0], /HttpOnly/);
    const callback = '/api/v2/auth/github/callback?code=' + user;
    const invalid = await fetch(base + callback + '&state=wrong', { headers: { cookie }, redirect: 'manual' });
    assert.equal(invalid.headers.get('location'), '/?login_error=state');
    const signed = await fetch(base + callback + '&state=' + state, { headers: { cookie }, redirect: 'manual' });
    assert.equal(signed.headers.get('location'), '/#/p/p_example');
    return signed.headers.getSetCookie().find((value) => value.startsWith('weft_github_session=')).split(';')[0];
  }

  async function act(cookie, path, body) {
    const response = await fetch(base + path, { method: body ? 'POST' : 'GET', headers: { cookie, 'Content-Type': 'application/json' },
      body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  }

  try {
    assert.equal((await get('/api/v2/home')).status, 401);
    const [owner, member, stranger] = await Promise.all(['tester', 'colleague', 'stranger'].map(login));
    assert.equal((await act(owner + 'x', '/api/v2/home')).status, 401);
    const imported = await act(owner, '/api/v2/github/import', { repo: 'tester/review-demo' });
    assert.equal(imported.status, 201);
    const id = imported.body.projectId;
    const read = '/api/v2/project?id=' + id;
    const project = await act(owner, read);
    assert.equal(project.body.team.ownerLogin, 'tester');
    assert.deepEqual(project.body.team.members.map((item) => item.login).sort(), ['colleague', 'tester']);
    assert.equal((await act(member, read)).body.access.role, 'member');
    assert.equal((await act(member, read)).body.access.teamReviewed, false);
    await act(member, '/api/v2/project/team/acknowledge', { project: id });
    assert.equal((await act(member, read)).body.access.teamReviewed, true);
    assert.equal((await act(owner, read)).body.access.teamReviewed, false);
    assert.equal((await act(stranger, read)).status, 403);
    assert.ok(!(await act(stranger, '/api/v2/home')).body.projects.some((item) => item.id === id));
    assert.equal((await act(member, '/api/v2/project/archive', { id })).status, 403);
    assert.equal((await act(member, '/api/v2/settings/github', { token: 'test' })).status, 403);

    const framework = { modules: [{ id: 'M1', name: '接口' }, { id: 'M2', name: '报表' }],
      tasks: [{ id: 'T1', title: '验证查询', module: 'M1' }, { id: 'T2', title: '生成报表', module: 'M2' }] };
    assert.equal((await act(owner, '/api/v2/framework/save', { project: id, framework })).status, 200);
    const moduleWrite = (module, name) => ({ project: id, id: module, fields: { name } });
    assert.equal((await act(member, '/api/v2/project/module', moduleWrite('M1', '新接口'))).status, 403);
    assert.equal((await act(member, '/api/v2/project/team', { project: id })).status, 403);
    const assigned = await act(owner, '/api/v2/project/team', { project: id,
      members: [{ login: 'colleague', modules: ['M1'], editModules: ['M1'], editTasks: ['M1'] }] });
    assert.equal(assigned.status, 200);
    assert.deepEqual((await act(member, read)).body.access.editModules, ['M1']);
    assert.equal((await act(member, '/api/v2/project/module', moduleWrite('M1', '查询接口'))).status, 200);
    assert.equal((await act(member, '/api/v2/project/module', moduleWrite('M2', '新报表'))).status, 403);
    const updates = '/api/v2/project/tasks';
    assert.equal((await act(member, updates, { project: id, tasks: [{ id: 'T1', status: 'done' }, { id: 'T2', status: 'done' }] })).status, 403);
    assert.equal((await act(member, read)).body.framework.tasks.find((item) => item.id === 'T1').status, 'todo');
    assert.equal((await act(member, updates, { project: id, tasks: [{ id: 'T1', status: 'done' }] })).status, 200);
    assert.equal((await act(member, updates, { project: id, tasks: [{ id: 'T1', assignee: 'colleague' }] })).status, 403);
    assert.equal((await act(member, '/api/v2/framework/save', { project: id, framework })).status, 403);
    assert.equal((await act(member, '/api/v2/project/reopen-stage', { project: id, stage: 'clarify' })).status, 403);

    const issueRoute='/api/v2/project/github/issues/import';
    const preview=await act(owner,issueRoute+'?project='+id);
    assert.equal(preview.status,200);
    assert.equal(preview.body.hasNext,true);
    assert.deepEqual(preview.body.issues,[{number:21,title:'接入交付日报',taskId:null}]);
    assert.equal((await act(owner,issueRoute+'?project='+id+'&page=2')).body.hasNext,false);
    assert.equal((await act(member,issueRoute+'?project='+id)).status,403);
    const issueInput={project:id,repo:'tester/review-demo',module:'M2',expectedRev:preview.body.rev,numbers:[21]};
    assert.equal((await act(member,issueRoute,issueInput)).status,403);
    assert.equal((await act(owner,issueRoute,{...issueInput,repo:'tester/another'})).status,409);
    assert.equal((await act(owner,issueRoute,{...issueInput,numbers:[21,22]})).status,409);
    assert.equal((await act(owner,issueRoute,{...issueInput,numbers:[20]})).status,409);
    externalIssueState='closed';
    assert.equal((await act(owner,issueRoute,issueInput)).status,409);
    externalIssueState='open';
    assert.ok(!(await act(owner,read)).body.framework.tasks.some(t=>t.issue===21));
    beforeIssueDetail=async()=>{
      const changed=await act(owner,updates,{project:id,tasks:[{id:'T2',note:'并发编辑保留'}]});
      assert.equal(changed.status,200);
    };
    try{assert.equal((await act(owner,issueRoute,issueInput)).status,409);}
    finally{beforeIssueDetail=null;}
    const fresh=await act(owner,issueRoute+'?project='+id);
    const importedIssue=await act(owner,issueRoute,{...issueInput,expectedRev:fresh.body.rev});
    assert.equal(importedIssue.status,200,JSON.stringify(importedIssue.body.error));
    const item=importedIssue.body.framework.tasks.find(t=>t.issue===21);
    assert.equal(item.title,'接入交付日报');
    assert.equal(item.module,'M2');
    assert.equal(item.status,'todo');
    assert.equal(item.note,'显示当天已完成的任务');
    assert.equal(importedIssue.body.framework.tasks.find(t=>t.id==='T2').note,'并发编辑保留');
    const repeated=await act(owner,issueRoute+'?project='+id);
    assert.equal(repeated.body.issues[0].taskId,item.id);
    assert.equal((await act(owner,issueRoute,{...issueInput,expectedRev:repeated.body.rev})).status,409);
    externalIssueState='closed';
    try{
      const {syncProjectByRepo}=await import('../src/v2/sync.mjs');
      await syncProjectByRepo('tester/review-demo',undefined,21);
      assert.equal((await act(owner,read)).body.framework.tasks.find(t=>t.id===item.id).status,'done');
    }finally{externalIssueState='open';}

    const diffPath = '/api/v2/project/review/diff?id=' + id + '&pr=7';
    assert.equal((await act(member, diffPath)).status, 403);
    const diff = await act(owner, diffPath);
    assert.equal(diff.status, 200);
    assert.match(diff.body.files[0].patch, /\+new/);
    const started = await act(owner, '/api/v2/project/review', { project: id, pr: 7 });
    assert.equal(started.status, 202);
    const jobPath = '/api/ai/jobs/' + started.body.job.id;
    assert.equal((await act(member, jobPath)).status, 404);
    let job;
    for (let i = 0; i < 50; i += 1) {
      job = (await act(owner, jobPath)).body.job;
      if (job.status !== 'running') break;
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    assert.equal(job.status, 'done', JSON.stringify(job.error));
    const journalPath='/api/v2/project/delivery-jobs?project='+id;
    const records=await act(owner,journalPath);
    assert.equal(records.status,200);
    assert.deepEqual(records.body.jobs.map(({id,kind,status,stage,pr})=>({id,kind,status,stage,pr})),
      [{id:job.id,kind:'v2:review',status:'done',stage:'saved',pr:7}]);
    assert.deepEqual((await act(member,journalPath)).body.jobs,[]);
    assert.equal((await act(stranger,journalPath)).status,403);
    const journalView=read+'&view=delivery-jobs';
    assert.deepEqual((await act(owner,read)).body.deliveryJobs,records.body.jobs);
    assert.deepEqual((await act(member,read)).body.deliveryJobs,[]);
    assert.deepEqual((await act(owner,journalView)).body,records.body);
    assert.deepEqual((await act(owner,journalView+'&task=T1')).body.jobs,[]);
    assert.deepEqual((await act(member,journalView)).body.jobs,[]);
    assert.equal((await act(stranger,journalView)).status,403);
    const review = job.result.review.id;
    const approval = '/api/v2/project/review/human';
    assert.equal((await act(member, approval, { project: id, review, approved: true, by: 'tester' })).status, 403);
    assert.equal((await act(owner, approval, { project: id, review, approved: true })).status, 400);
    const approved = await act(owner, approval, { project: id, review, approved: true, by: 'colleague', note: '由负责人验证边界行为。' });
    assert.equal(approved.body.review.human.by, 'tester');
    const merge = '/api/v2/project/review/merge';
    const threads='/api/v2/agent/threads/t_'+id.slice(2);
    async function agentSnapshot(condition){
      for(let i=0;i<150;i++){
        const snapshot=(await act(owner,threads)).body;
        if(condition(snapshot))return snapshot;
        await new Promise(resolve=>setTimeout(resolve,20));
      }
      assert.fail('未取得预期的审批状态');
    }
    async function requestMerge(reviewId){
      nextTool={pr:7,reviewId};
      const turn=await act(owner,threads+'/turns',{message:'请提交当前 PR 的合并审批'});
      assert.equal(turn.status,202);
      const waiting=await agentSnapshot(s=>s.run?.id===turn.body.runId&&s.pending?.approvals?.length);
      return {path:'/api/v2/agent/approvals/'+waiting.pending.approvals[0].id,runId:turn.body.runId};
    }
    async function requestMergeFromReview(reviewId){
      const started=await act(owner,merge,{project:id,review:reviewId});
      assert.equal(started.status,202,JSON.stringify(started.body.error));
      const waiting=await agentSnapshot(s=>s.run?.id===started.body.runId&&s.pending.approvals[0]?.id===started.body.approvalId);
      return {path:'/api/v2/agent/approvals/'+started.body.approvalId,runId:started.body.runId,
        guard:waiting.pending.approvals[0].details.guard};
    }
    async function rejectMerge(pending){
      const result=await act(owner,pending.path,{decision:'rejected',note:'负责人要求进一步验证'});
      assert.equal(result.status,202);
      await agentSnapshot(s=>s.events?.some(e=>e.runId===pending.runId&&e.type==='run.ended'));
    }
    const firstRequest=await requestMerge(review);
    assert.equal((await act(member,firstRequest.path,{decision:'rejected'})).status,403);
    await rejectMerge(firstRequest);
    const rejected=(await act(owner,read)).body.reviews.find(r=>r.id===review);
    assert.equal(rejected.status,'ai_review');
    assert.deepEqual([rejected.human.approved,rejected.human.by,rejected.human.via,rejected.human.note],
      [false,'tester','approval','负责人要求进一步验证']);
    const afterRejection=await requestMergeFromReview(review);
    assert.equal(mergedHead,undefined);
    assert.equal((await act(owner,afterRejection.path,{decision:'approved'})).status,422);
    await rejectMerge(afterRejection);
    const staleRequest=await requestMerge(review);
    assert.equal((await act(owner,approval,{project:id,review,approved:true,note:'较新的人工复核'})).status,200);
    assert.equal((await act(owner,staleRequest.path,{decision:'approved',note:'较早的审批'})).status,409);
    await rejectMerge(staleRequest);
    assert.equal((await act(owner,read)).body.reviews.find(r=>r.id===review).human.note,'较新的人工复核');
    assert.equal(mergedHead,undefined);
    reviewHead = 'c'.repeat(40);
    assert.equal((await act(owner, merge, { project: id, review })).status, 409);
    assert.equal(mergedHead, undefined);
    reviewHead = 'a'.repeat(40);
    reviewCheck = 'failure';
    try {
      const checks = await act(member, '/api/v2/project/review/checks?id=' + id + '&pr=7');
      assert.equal(checks.status, 200);
      assert.equal(checks.body.sha, reviewHead);
      assert.equal(checks.body.items[0].conclusion, 'failure');
      assert.equal((await act(owner, merge, { project: id, review })).status, 409);
    } finally { reviewCheck = 'success'; }
    moveBaseDuringCheck=true;
    try{
      const stale=await act(owner,merge,{project:id,review});
      assert.equal(stale.status,409);
      assert.match(stale.body.error,/检查期间/);
      assert.equal(mergedHead,undefined);
    }finally{moveBaseDuringCheck=false;reviewBase='b'.repeat(40);}
    const finalRequest=await requestMerge(review);
    assert.equal((await act(owner,finalRequest.path,{decision:'approved',note:'负责人核对了当前提交'})).status,202);
    await agentSnapshot(s=>s.events?.some(e=>e.runId===finalRequest.runId&&e.type==='run.ended'));
    const merged=(await act(owner,read)).body;
    assert.equal(merged.reviews.find(r=>r.id===review).human.via,'approval');
    assert.deepEqual(merged.reviewAudit.map(entry => entry.action), ['approved','rejected','rejected','approved','approved','merged']);
    assert.equal(mergedHead, reviewHead);

    reviewVerdict='pass';
    const second=await act(owner,'/api/v2/project/review',{project:id,pr:7});
    assert.equal(second.status,202);
    let next;
    for(let i=0;i<50;i++){
      next=(await act(owner,'/api/ai/jobs/'+second.body.job.id)).body.job;
      if(next.status!=='running')break;
      await new Promise(r=>setTimeout(r,20));
    }
    assert.equal(next.status,'done');
    const newReview=next.result.review.id;
    const decision={project:id,review:newReview,approved:true};
    reviewCheck='';
    assert.equal((await act(owner,approval,decision)).status,400);
    reviewCheck='success';
    assert.equal((await act(owner,approval,decision)).status,200);
    reviewCheck='';
    const calls=agentModelCalls;
    const refused=await requestMergeFromReview(newReview);
    refuseMerge=true;
    try{
      const before=mergeCalls;
      const decision={decision:'approved',note:'人工验证',idempotencyKey:'refused-approval'};
      const attempts=await Promise.all([act(owner,refused.path,decision),act(owner,refused.path,decision)]);
      assert.deepEqual(attempts.map(r=>r.status),[202,202]);
      assert.equal(attempts.filter(r=>r.body.idempotent).length,1);
      const stopped=await agentSnapshot(s=>s.events.some(e=>e.runId===refused.runId&&e.type==='run.ended'));
      assert.equal(stopped.run.status,'failed');
      assert.match(stopped.run.error.message,/GitHub 拒绝合并/);
      const current=(await act(owner,read)).body.reviews.find(r=>r.id===newReview);
      assert.equal(current.human.approvalId,refused.path.split('/').at(-1));
      assert.equal(current.status,'approved');
      assert.equal(current.mergeCommit,null);
      assert.equal(mergeCalls,before+1);
    }finally{refuseMerge=false;}
    const missing=await requestMergeFromReview(newReview);
    assert.equal((await requestMergeFromReview(newReview)).path,missing.path);
    assert.equal(missing.guard.needsNote,true);
    assert.match(missing.guard.reasons.join('。'),/没有通过的检查证据/);
    assert.equal(missing.guard.verdict,'pass');
    assert.equal(missing.guard.head,reviewHead);
    assert.equal(missing.guard.base,reviewBase);
    assert.equal((await act(owner,missing.path,{decision:'approved'})).status,422);
    assert.equal((await act(member,missing.path,{decision:'approved',note:'核对验收'})).status,403);
    const approvalDecision={decision:'approved',note:'已在预览环境核对验收场景',idempotencyKey:'review-approval-retry'};
    const before=mergeCalls;
    const attempts=await Promise.all([act(owner,missing.path,approvalDecision),act(owner,missing.path,approvalDecision)]);
    assert.deepEqual(attempts.map(r=>r.status),[202,202]);
    assert.equal(attempts.filter(r=>r.body.idempotent).length,1);
    const finished=await agentSnapshot(s=>s.events?.some(e=>e.runId===missing.runId&&e.type==='run.ended'));
    assert.equal(finished.events.find(e=>e.runId===missing.runId&&e.type==='tool.result').data.summary,'PR 已合并');
    assert.equal((await act(owner,missing.path,approvalDecision)).body.idempotent,true);
    assert.equal((await act(owner,missing.path,{...approvalDecision,idempotencyKey:'another-key'})).status,409);
    reportedMerge=mergeSha;
    try{
      const again=await act(owner,merge,{project:id,review:newReview});
      assert.equal(again.status,200);
      assert.deepEqual(again.body.merged,{merged:true,sha:mergeSha});
    }finally{reportedMerge='';}
    assert.equal(mergeCalls,before+1);
    assert.equal(agentModelCalls,calls);

    const {createDeliveryJournal}=await import('../server/delivery-jobs.mjs');
    const {AGENT_DIR,updateProject}=await import('../src/v2/store.mjs');
    reviewCheck='success';
    async function aiReview(){
      const sent=await act(owner,'/api/v2/project/review',{project:id,pr:7});
      assert.equal(sent.status,202,JSON.stringify(sent.body.error));
      for(let i=0;i<100;i++){
        const {body}=await act(owner,'/api/ai/jobs/'+sent.body.job.id);
        if(body.job.status!=='running')return body.job;
        await new Promise(r=>setTimeout(r,10));
      }
      assert.fail('独立审核没有完成');
    }
    const confirmDesign=['requirements','framework','interfaces','architecture'];
    await updateProject(id,doc=>{
      doc.clarify.summary={goal:'验证销售查询'};
      doc.framework.interfaces=[{id:'I1',name:'查询',path:'/query',module:'M1'}];
      doc.architecture.folders=[{path:'src',purpose:'Web'}];
      for(const stage of ['clarify','framework','architecture'])doc[stage].status='confirmed';
      doc.confirmation={confirm:confirmDesign};
    });
    const taskDelivery='/api/v2/project/task-delivery';
    const linked=await act(member,taskDelivery,{project:id,task:'T1',pr:7});
    assert.equal(linked.status,200);
    const original=linked.body.framework.tasks.find(t=>t.id==='T1').pull.baselineRevs;
    assert.ok(original);
    assert.equal(linked.body.github.pulls.find(p=>p.number===7).headSha,reviewHead);
    await updateProject(id,d=>{d.reviews.unshift({...d.reviews[0],id:'rv_legacy_fixture',status:'approved',scopeHash:null});});
    const legacy=(await act(owner,read)).body.reviews[0];
    assert.equal(legacy.freshness,'unrecorded');
    assert.equal((await act(owner,approval,{project:id,review:legacy.id,approved:true})).status,409);
    const criteria=async (task,acceptance)=>{
      const current=(await act(owner,read)).body;
      const response=await fetch(base+'/api/v2/project/artifacts/tasks',{method:'PATCH',
        headers:{cookie:task==='T1'?member:owner,'Content-Type':'application/json'},body:JSON.stringify({
          project:id,expectedRev:current.delivery.versions.tasks.rev,value:{tasks:[{id:task,acceptance}]}})});
      assert.equal(response.status,200);
    };
    const human=review=>act(owner,approval,{project:id,review,approved:true});
    await criteria('T1',['只能查询已授权记录']);
    await criteria('T2',['不属于 PR 的报表验收']);
    const scoped=(await aiReview()).result.review.id;
    assert.match(reviewPrompt,/只能查询已授权记录/);
    assert.doesNotMatch(reviewPrompt,/不属于 PR 的报表验收/);
    await criteria('T2',['更新无关报表']);
    assert.equal((await human(scoped)).status,200);
    const pending=await requestMerge(scoped);
    await criteria('T1',['空结果要显示提示']);
    const stale=(await act(owner,read)).body.reviews.find(r=>r.id===scoped);
    assert.equal(stale.human.approved,true);
    assert.equal(stale.freshness,'scope');
    assert.equal((await human(scoped)).status,409);
    assert.equal((await act(owner,merge,{project:id,review:scoped})).status,409);
    assert.equal((await act(owner,pending.path,{decision:'approved'})).status,409);
    await rejectMerge(pending);
    assert.equal((await act(owner,read)).body.reviews.find(r=>r.id===scoped).human.approved,true);
    beforeReviewReply=()=>criteria('T1',['允许按日期过滤']);
    const changed=(await aiReview());
    beforeReviewReply=null;
    assert.equal(changed.status,'error');
    assert.match(changed.error.message,/审核范围已变化/);
    assert.equal((await act(owner,read)).body.reviews.find(r=>r.pr===7).id,scoped);
    beforeReviewReply=()=>{reviewState='closed';};
    const closed=await aiReview();
    beforeReviewReply=null;reviewState='open';
    assert.equal(closed.status,'error');
    assert.match(closed.error.message,/审核期间已更新或关闭/);
    const acceptanceReview=(await aiReview()).result.review.id;
    assert.equal((await human(acceptanceReview)).status,200);
    assert.equal((await act(owner,taskDelivery,{project:id,task:'T2',pr:7})).status,200);
    assert.equal((await human(acceptanceReview)).status,409);

    const confirmed=(await aiReview()).result.review.id;
    const draft=await act(owner,'/api/v2/project/reopen-stage',{project:id,stage:'clarify'});
    assert.equal(draft.status,200);
    assert.equal(draft.body.reviews.find(r=>r.id===confirmed).freshness,'draft');
    assert.ok(draft.body.baselineChanges.includes('requirements'));
    assert.equal((await act(owner,'/api/v2/project/review',{project:id,pr:7})).status,409);
    assert.equal((await act(owner,'/api/v2/clarify/save-summary',{project:id,summary:{goal:'新版销售查询需求'}})).status,200);
    for(const stage of ['clarify','framework','architecture']){
      assert.equal((await act(owner,'/api/v2/'+stage+'/confirm',{project:id})).status,200);
    }
    const refreshed=await act(member,taskDelivery,{project:id,task:'T1',pr:7});
    assert.equal(refreshed.status,200);
    assert.equal(refreshed.body.reviews.find(r=>r.id===confirmed).freshness,'design');
    assert.equal(refreshed.body.taskBaselines.T1.state,'stale');
    assert.deepEqual(refreshed.body.taskBaselines.T1.changed,['requirements']);
    assert.deepEqual(refreshed.body.framework.tasks.find(t=>t.id==='T1').pull.baselineRevs,original);
    const latest=(await aiReview()).result.review.id;
    assert.equal((await human(latest)).status,400);
    const verified=await act(owner,approval,{project:id,review:latest,approved:true,note:'已按新版需求验证 PR 和验收标准'});
    assert.equal(verified.status,200);
    const finalApproval=await requestMergeFromReview(latest);
    assert.equal(finalApproval.guard.githubChecks[0].conclusion,'success');
    assert.equal(finalApproval.guard.preview.running,false);
    await criteria('T1',['允许按日期过滤','再次修改验收']);
    assert.equal((await act(owner,finalApproval.path,{decision:'approved',note:'确认旧范围'})).status,409);
    await rejectMerge(finalApproval);
    const updatedReview=(await aiReview()).result.review.id;
    const deliveryApproval=await requestMergeFromReview(updatedReview);
    await updateProject(id,d=>{d.framework.tasks.push({id:'T4',title:'独立工作项',module:'M1'});});
    assert.equal((await act(owner,deliveryApproval.path,{decision:'approved',note:'已按新版验收范围核对'})).status,202);
    await agentSnapshot(s=>s.events?.some(e=>e.runId===deliveryApproval.runId&&e.type==='run.ended'));
    const delivered=await act(owner,read);
    assert.deepEqual(delivered.body.framework.tasks.find(t=>t.id==='T1').pull.baselineRevs,original);
    assert.equal(delivered.body.framework.tasks.find(t=>t.id==='T1').pull.state,'merged');
    assert.equal(delivered.body.reviews.find(r=>r.id===updatedReview).human.approvalId,deliveryApproval.path.split('/').at(-1));

    // Force the project write to fail after the mock confirms the remote merge.
    reviewHead='c'.repeat(40);
    await updateProject(id,d=>{
      const task=d.framework.tasks.find(t=>t.id==='T1');
      task.status='doing';
      Object.assign(task.pull,{state:'open',sha:reviewHead,mergeCommit:''});
      d.scaffold={status:'pr_open',branch:'feature',pr:7,commit:reviewHead};
    });
    const partialReview=(await aiReview()).result.review.id;
    const partial=await requestMergeFromReview(partialReview);
    const history=join(AGENT_DIR,'history',id);
    const previousHistory=history+'-fixture';
    let moved=false;
    onMerge=async()=>{
      await rename(history,previousHistory);
      moved=true;
      await writeFile(history,'fixture blocks history directory');
    };
    try{
      const calls=mergeCalls;
      assert.equal((await act(owner,partial.path,{decision:'approved',note:'核对验收'})).status,202);
      const failed=await agentSnapshot(s=>s.events.some(e=>e.runId===partial.runId&&e.type==='run.ended'));
      assert.equal(failed.run.status,'failed');
      assert.match(failed.run.error.message,new RegExp('GitHub 已合并 PR #7.*'+mergeSha+'.*Weft 保存结果失败'));
      const current=(await act(owner,read)).body.reviews.find(r=>r.id===partialReview);
      assert.equal(current.human.approvalId,partial.path.split('/').at(-1));
      assert.equal(current.status,'approved');
      assert.equal(mergeCalls,calls+1);
    }finally{
      onMerge=null;
      if(moved){await rm(history,{force:true});await rename(previousHistory,history);}
    }
    const sync='/api/v2/project/github/sync';
    reportedMerge=mergeSha;
    const remoteCalls=mergeCalls;
    try{
      const before=(await act(owner,read)).body;
      const beforeHuman=before.reviews.find(r=>r.id===partialReview).human;
      assert.equal((await act(member,sync,{project:id})).status,403);
      prReadUnavailable=true;
      const unavailable=await act(owner,sync,{project:id});
      assert.equal(unavailable.status,200);
      assert.deepEqual(unavailable.body.pullSync,{recovered:[],unresolved:[],unavailable:[7]});
      assert.equal((await act(owner,read)).body.reviews.find(r=>r.id===partialReview).status,'approved');
      prReadUnavailable=false;
      const recovered=await act(owner,sync,{project:id});
      assert.equal(recovered.status,200);
      assert.deepEqual(recovered.body.pullSync,{recovered:[7],unresolved:[],unavailable:[]});
      const after=(await act(owner,read)).body;
      const saved=after.reviews.find(r=>r.id===partialReview);
      assert.deepEqual(saved.human,beforeHuman);
      assert.equal(saved.status,'merged');
      assert.equal(saved.mergeCommit,mergeSha);
      assert.equal(after.framework.tasks.find(t=>t.id==='T1').status,'done');
      assert.equal(after.framework.tasks.find(t=>t.id==='T1').pull.mergeCommit,mergeSha);
      assert.equal(after.scaffold.status,'merged');
      assert.equal(after.scaffold.mergedAt,saved.mergedAt);
      assert.equal(after.reviewAudit.at(-1).action,'merge_synced');
      assert.equal(after.reviewAudit.at(-1).actor,'GitHub 同步');
      const synced=await agentSnapshot(s=>s.events.some(e=>e.data?.code==='GITHUB_MERGE_SYNCED'));
      const notice=synced.events.find(e=>e.data?.code==='GITHUB_MERGE_SYNCED');
      assert.match(notice.data.message,/PR #7.* ffffffffffff/);
      assert.equal((await act(owner,sync,{project:id})).status,200);
      assert.deepEqual((await act(owner,read)).body.reviewAudit,after.reviewAudit);
      assert.equal((await act(owner,threads)).body.events.filter(e=>e.data?.code==='GITHUB_MERGE_SYNCED').length,1);
      assert.equal(mergeCalls,remoteCalls);
    }finally{reportedMerge='';prReadUnavailable=false;}

    await updateProject(id,d=>{d.framework.tasks.push({id:'T3',title:'验证交付作业找回',module:'M1'});});
    const journal=createDeliveryJournal(join(AGENT_DIR,'jobs'));
    const recoveryId='job_'+'9'.repeat(32);
    const forkId='job_'+'8'.repeat(32);
    const policyPath='/api/v2/project/delivery-jobs/reconcile';
    const seed=job=>journal.start({id:job,project:id,kind:'v2:ai-task',actorId:8,repo:'tester/review-demo',taskId:'T3',
      baseline:{requirements:1,framework:2,interfaces:3,architecture:4}});
    const interrupted=await seed(recoveryId);
    await interrupted.checkpoint('branch_prepared',{branch:'weft/task-T3',base:'main'});
    await interrupted.checkpoint('commit_created',{commit:recoveryHead});
    const fork=await seed(forkId);
    await fork.checkpoint('branch_prepared',{branch:'weft/task-T3',base:'main'});
    await fork.checkpoint('pull_created',{pr:8});
    await fork.finish('error');
    assert.equal((await act(member,journalPath+'&task=T3')).body.jobs.length,2);
    assert.equal((await act(member,journalPath+'&task=T2')).body.jobs.length,0);
    assert.equal((await act(member,policyPath,{project:id,job:recoveryId})).status,403);
    assert.equal((await act(owner,'/api/ai/jobs/'+recoveryId)).status,404);
    assert.equal((await act(member,'/api/ai/jobs/'+recoveryId)).body.job.status,'error');
    assert.equal((await act(owner,policyPath,{project:id,job:forkId})).status,409);
    const recovered=await act(owner,policyPath,{project:id,job:recoveryId});
    assert.equal(recovered.status,200,JSON.stringify(recovered.body.error));
    assert.equal(recovered.body.pr,9);
    const task=recovered.body.project.framework.tasks.find(t=>t.id==='T3');
    assert.equal(task.pull.sha,recoveryHead);
    assert.equal(task.pull.baselineRevs.architecture,4);
    assert.equal(recovered.body.project.reviewAudit.at(-1).action,'reconciled');
    assert.deepEqual((await act(owner,policyPath,{project:id,job:recoveryId})).body.project.reviewAudit,
      recovered.body.project.reviewAudit);
    await updateProject(id,doc=>{doc.framework.tasks.find(t=>t.id==='T3').pull.number=10;});
    assert.equal((await act(owner,policyPath,{project:id,job:recoveryId})).status,409);
    assert.equal((await act(owner,read)).body.framework.tasks.find(t=>t.id==='T3').pull.number,10);

    includeCollaborator = false;
    assert.equal((await act(owner, '/api/v2/project/team/sync', { project: id })).status, 200);
    assert.equal((await act(member, read)).status, 403);
    const logout = await fetch(base + '/api/v2/auth/logout', { method: 'POST', headers: { cookie: owner } });
    assert.ok(logout.headers.getSetCookie().some((value) => /weft_github_session=.*Max-Age=0/.test(value)));
  } finally {
    includeCollaborator = true;
    reviewVerdict='needs_work';
    reviewCheck='success';
    reviewState='open';
    globalThis.fetch = savedFetch;
    for (const [key, value] of Object.entries(previous)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
});
