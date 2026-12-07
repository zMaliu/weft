#!/usr/bin/env node
// 本地控制台服务：零依赖，只监听回环地址。
// 本服务默认只监听回环地址，鉴权应交给部署环境中的反向代理。
// 数据出口只有一个：buildReport。网页看到的判据与 CLI 看到的必然是同一份。

import { createServer } from 'node:http';
import { createHmac, timingSafeEqual } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { mkdir, readFile, readdir, realpath, stat, writeFile } from 'node:fs/promises';
import { homedir } from 'node:os';

import { fileURLToPath } from 'node:url';
import { dirname, extname, join, resolve, sep } from 'node:path';
import { buildReport } from '../src/report.mjs';
import { makeProject } from '../src/spec/model.mjs';
import { attributeCommits } from '../src/git/attribution.mjs';
import { traceEntity } from '../src/trace.mjs';
import {
  addManualLink,
  httpError,
  listProjects,
  relativeToApp,
  resolveProject,
  saveProject,
} from '../src/projects.mjs';
import {
  createDoc,
  discardDraft,
  homePayload,
  listDocs,
  promoteDraft,
  projectPayload,
  readDoc,
  saveDraft,
  seedFromDoc,
} from '../src/workspace.mjs';
import {
  createIdea as createV2Idea,
  createProject as createV2Project,
  createProjectFromGithub as createV2ProjectFromGithub,
  createProjectFromIdea as createV2ProjectFromIdea,
  findProjectByGithub as findV2ProjectByGithub,
  listIdeas as listV2Ideas,
  listProjects as listV2Projects,
  markIdeaTransferred as markV2IdeaTransferred,
  projectPayload as v2Payload,
  readIdea as readV2Idea,
  readProject as readV2Project,
  saveAnswers as saveV2Answers,
  saveArchitecture as saveV2Architecture,
  saveClarify as saveV2Clarify,
  saveFramework as saveV2Framework,
  saveGithub as saveV2Github,
  saveIdeaAnalysis as saveV2IdeaAnalysis,
  saveIdeaAnswers as saveV2IdeaAnswers,
  saveIdeaQuestions as saveV2IdeaQuestions,
  updateIdea as updateV2Idea,
  saveProject as saveV2Project,
  saveTasks as saveV2Tasks,
  setStep as setV2Step,
} from '../src/v2/store.mjs';
import {
  ensureProjectGithubFresh,
  ensureWebhookForDoc,
  githubSyncState,
  startAutoSync,
  syncAll as syncAllGithub,
  syncProjectByRepo,
} from '../src/v2/sync.mjs';
import {
  clearGithubToken,
  createIssue as createGithubIssue,
  createRepo as createGithubRepo,
  commitFiles as commitGithubFiles,
  compareBranches as compareGithubBranches,
  createBranchRef as createGithubBranch,
  createPullRequest as createGithubPullRequest,
  getBranchSha as getGithubBranchSha,
  getPullRequest as getGithubPullRequest,
  mergePullRequest as mergeGithubPullRequest,
  getReadme as getGithubReadme,
  getRepoExtras as getGithubRepoExtras,
  getRepoTree as getGithubRepoTree,
  githubError,
  githubStatus,
  getRepo as getGithubRepo,
  listUserRepos as listGithubRepos,
  publicBaseUrl,
  putFile as putGithubFile,
  repoNameFrom,
  saveGithubToken,
  syncRepo as syncGithubRepo,
  webhookSecret,
} from '../src/v2/github.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '..');
const PUBLIC = join(APP, 'public');
const VERSION = '1.7.0';
const FS_ROOT = process.env.LOOM_FS_ROOT || homedir();

function isInsideRoot(target, root) {
  return target === root || target.startsWith(root + sep);
}

function expandPath(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const expanded = raw === '~' ? homedir() : (raw.startsWith('~/') ? homedir() + raw.slice(1) : raw);
  return resolve(expanded);
}

async function resolveFsRoot() {
  try {
    return await realpath(FS_ROOT);
  } catch {
    return FS_ROOT;
  }
}

async function writeScaffoldLocal(dir, files) {
  const root = await resolveFsRoot();
  const real = await realpath(dir);
  if (!isInsideRoot(real, root)) return { written: 0, note: '本地目录不在允许范围内，未写入' };
  const entries = await readdir(real);
  if (entries.length) return { written: 0, note: '本地目录非空，未写入' };
  let written = 0;
  for (const file of files) {
    const target = resolve(real, file.path);
    if (!isInsideRoot(target, real)) continue;
    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, file.content, 'utf8');
    written += 1;
  }
  return { written, note: '' };
}

async function normalizeLocalPath(value) {
  const target = expandPath(value);
  if (!target) return '';
  const root = await resolveFsRoot();
  const real = await realpath(target).catch(() => '');
  if (!real) throw httpError(400, '本地目录不存在：' + target);
  if (!isInsideRoot(real, root)) throw httpError(400, '只能选择 ' + root + ' 下的目录');
  const info = await stat(real);
  if (!info.isDirectory()) throw httpError(400, '请选择文件夹，不是文件');
  return real;
}
const BODY_LIMIT = 8 * 1024 * 1024;
const JOB_TTL = 60 * 60 * 1000;

// AI 生成可能超过 Cloudflare 的 100 秒响应上限，所以走「后台任务 + 轮询」：
// POST 立即返回 job id，生成在服务端继续跑，客户端短请求轮询结果。
const jobs = new Map();
let jobSeq = 0;

function startJob(kind, task) {
  const id = 'job_' + Date.now().toString(36) + '_' + (jobSeq += 1);
  const job = { id, kind, status: 'running', startedAt: Date.now(), finishedAt: null, result: null, error: null };
  jobs.set(id, job);
  task()
    .then((result) => {
      job.status = 'done';
      job.result = result;
      job.finishedAt = Date.now();
    })
    .catch((err) => {
      job.status = 'error';
      job.error = { message: String((err && err.message) || err), detail: err && err.detail };
      job.finishedAt = Date.now();
    });
  return job;
}

function readJob(id) {
  const job = jobs.get(id);
  if (!job) throw httpError(404, '任务不存在：' + id);
  if (job.finishedAt && Date.now() - job.finishedAt > JOB_TTL) {
    jobs.delete(id);
    throw httpError(410, '任务结果已过期');
  }
  return {
    id: job.id,
    kind: job.kind,
    status: job.status,
    elapsedMs: (job.finishedAt || Date.now()) - job.startedAt,
    result: job.result,
    error: job.error,
  };
}

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.txt': 'text/plain; charset=utf-8',
};

// ── .env：零依赖解析，只补空缺，不覆盖已注入的环境变量 ──────────────
function loadDotEnv() {
  const path = join(APP, '.env');
  try {
    const text = readFileSync(path, 'utf8');
    for (const raw of text.split('\n')) {
      const line = raw.trim();
      if (!line || line.startsWith('#')) continue;
      const eq = line.indexOf('=');
      if (eq < 0) continue;
      const key = line.slice(0, eq).trim();
      let value = line.slice(eq + 1).trim();
      if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1);
      }
      if (key && process.env[key] === undefined) process.env[key] = value;
    }
  } catch {
    /* 没有 .env 就只依赖真实环境变量 */
  }
}

loadDotEnv();

// ── AI 生成层：懒加载，模块没就绪时服务照常提供只读能力 ────────────
let aiModulePromise = null;
function loadAi() {
  if (!aiModulePromise) {
    aiModulePromise = import('../src/ai/index.mjs').catch((err) => ({ __error: err }));
  }
  return aiModulePromise;
}

async function requireAi() {
  const mod = await loadAi();
  if (mod.__error) {
    aiModulePromise = null; // 模块可能刚刚落地，下次请求重新尝试加载
    throw httpError(503, 'AI 生成层未就绪', String((mod.__error && mod.__error.message) || mod.__error));
  }
  return mod;
}

function aiConfigured() {
  return Boolean(process.env.DEEPSEEK_API_KEY);
}

// v4 工作区的 AI 能力（澄清追问 / 需求画像 / 框架 / 进度建议）。
let v2AiPromise = null;
function loadV2Ai() {
  if (!v2AiPromise) {
    v2AiPromise = import('../src/ai/v2.mjs').catch((err) => ({ __error: err }));
  }
  return v2AiPromise;
}

async function requireV2Ai() {
  const mod = await loadV2Ai();
  if (mod.__error) {
    v2AiPromise = null;
    throw httpError(503, 'AI 能力尚未就绪', String((mod.__error && mod.__error.message) || mod.__error));
  }
  return mod;
}

async function requireV2Doc(id) {
  if (!id) throw httpError(400, '缺少 project 参数');
  const doc = await readV2Project(id);
  if (!doc) throw httpError(404, '项目不存在：' + id);
  return doc;
}

async function requireV2Idea(id) {
  if (!id) throw httpError(400, '缺少 idea 参数');
  const idea = await readV2Idea(id);
  if (!idea) throw httpError(404, '想法不存在：' + id);
  return idea;
}

// ── 应答工具 ──────────────────────────────────────────────────────
function send(res, status, body, type) {
  res.writeHead(status, {
    'Content-Type': type || 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
  });
  res.end(body);
}

function sendJson(res, status, value) {
  send(res, status, JSON.stringify(value));
}

function readRawBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(httpError(413, '请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolveBody(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readBody(req) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        reject(httpError(413, '请求体过大'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) return resolveBody({});
      try {
        resolveBody(JSON.parse(raw));
      } catch {
        reject(httpError(400, '请求体不是合法 JSON'));
      }
    });
    req.on('error', reject);
  });
}

function projectMeta(project) {
  return {
    id: project.id,
    source: project.source,
    file: relativeToApp(project.file),
    ai: project.source === 'generated',
  };
}

// ── 图谱：一次把所有边算出来，前端只负责渲染 ─────────────────────
function buildGraph(seed) {
  const project = makeProject(seed);
  const report = buildReport(seed);
  const attribution = attributeCommits(project);
  const covered = new Set(project.evidence.flatMap((e) => e.accepts || []));

  const scenarios = project.scenarios.map((s) => ({
    ...s,
    acceptanceIds: (s.then || []).map((a) => a.id),
    contractIds: project.contracts.filter((c) => (c.scenarios || []).includes(s.id)).map((c) => c.id),
  }));

  const contracts = project.contracts.map((c) => ({
    ...c,
    taskIds: project.tasks.filter((t) => (t.contractIds || []).includes(c.id)).map((t) => t.id),
    scenarioTitles: (c.scenarios || []).map((sid) => project.scenarioIndex.get(sid)?.title || sid),
  }));

  const tasks = project.tasks.map((t) => ({
    ...t,
    evidenceIds: project.evidence.filter((e) => e.task === t.id).map((e) => e.id),
    commitShas: attribution.rows.filter((r) => r.taskId === t.id && r.confidence === 1).map((r) => r.sha),
    contractIds: t.contractIds || [],
  }));

  const modules = project.modules.map((m) => ({
    ...m,
    scenarioIds: project.scenarios.filter((s) => s.module === m.id).map((s) => s.id),
    taskIds: project.tasks.filter((t) => t.module === m.id).map((t) => t.id),
  }));

  const acceptances = project.acceptances.map((a) => ({
    ...a,
    covered: covered.has(a.id),
    evidenceIds: project.evidence.filter((e) => (e.accepts || []).includes(a.id)).map((e) => e.id),
  }));

  const evidence = project.evidence.map((e) => ({
    ...e,
    taskTitle: project.taskIndex.get(e.task)?.title || null,
  }));

  return {
    project: project.project,
    integrity: report.integrity,
    check: report.check,
    stats: report.stats,
    modules,
    scenarios,
    acceptances,
    contracts,
    tasks,
    evidence,
    commits: attribution.rows,
    attribution: {
      total: attribution.total,
      attributed: attribution.attributed,
      orphaned: attribution.orphaned,
      rate: attribution.rate,
      orphans: attribution.orphans,
      rule: attribution.rule,
    },
  };
}

// ── API 路由 ─────────────────────────────────────────────────────
function renderProjectReadme(doc) {
  const summary = doc.clarify && doc.clarify.summary ? doc.clarify.summary : {};
  const framework = doc.framework || {};
  const lines = [
    '# ' + doc.project.name,
    '',
    '> ' + doc.project.idea,
    '',
    '## 由织序 Weft 管理',
    '',
    '- 当前步骤：' + doc.project.step,
    '- 需求画像：' + (summary.goal || '待补充'),
    '- 模块：' + (framework.modules || []).length + ' 个',
    '- 接口：' + (framework.interfaces || []).length + ' 个',
    '- 任务：' + (framework.tasks || []).length + ' 个',
    '',
    '<!-- 这个仓库由织序 Weft 创建，项目信息会随 Weft 同步。 -->',
    '',
  ];
  return lines.join('\n');
}

async function bootstrapGithubProject(doc, { privateRepo = true } = {}) {
  const status = await githubStatus();
  if (!status.connected) return { github: null, error: null };
  try {
    const repo = await createGithubRepo({
      name: repoNameFrom(doc.project.name, 'weft-' + doc.project.id.slice(0, 8)),
      privateRepo,
      description: doc.project.idea,
    });
    doc.github = repo;
    await saveV2Github(doc, repo);
    void ensureWebhookForDoc(doc).catch(() => {});
    try {
      await putGithubFile(repo.fullName, 'README.md', renderProjectReadme(doc), 'chore: init from Weft');
    } catch {
      /* README 推送失败不阻塞建仓 */
    }
    return { github: doc.github, error: null };
  } catch (err) {
    return { github: null, error: err.message };
  }
}

async function fillReviewChecklists(ai, modules) {
  const list = Array.isArray(modules) ? modules : [];
  if (!list.length) return list;
  if (list.every((m) => Array.isArray(m.reviewChecklist) && m.reviewChecklist.length)) return list;
  if (typeof ai.suggestChecklists !== 'function') return list;
  try {
    const res = await ai.suggestChecklists({ modules: list });
    const byName = new Map((res.modules || []).map((m) => [String(m.name).toLowerCase(), m.reviewChecklist || []]));
    return list.map((m) => {
      const generated = byName.get(String(m.name).toLowerCase());
      return generated && generated.length ? { ...m, reviewChecklist: generated } : m;
    });
  } catch {
    return list;
  }
}

function normalizePlannedTasks(fresh, rawTasks) {
  const oldById = new Map((fresh.framework.tasks || []).map((t) => [t.id, t]));
  const oldByTitle = new Map((fresh.framework.tasks || []).map((t) => [String(t.title).toLowerCase(), t]));
  const modules = fresh.framework.modules || [];
  const byName = new Map(modules.map((m) => [String(m.name).toLowerCase(), m.id]));
  const byId = new Set(modules.map((m) => m.id));
  const usedIds = new Set();
  return (Array.isArray(rawTasks) ? rawTasks : []).map((task, index) => {
    const old = (task.id && oldById.get(task.id)) || oldByTitle.get(String(task.title).toLowerCase());
    let id = task.id || old?.id || 'T' + (index + 1);
    while (usedIds.has(id)) id = id + '-' + (index + 1);
    usedIds.add(id);
    const moduleId = byId.has(task.module) ? task.module : (byName.get(String(task.module).toLowerCase()) || (modules[0] && modules[0].id) || '');
    return {
      id,
      module: moduleId,
      title: String(task.title || ''),
      estimate: [1, 2, 3, 5, 8].includes(Number(task.estimate)) ? Number(task.estimate) : 3,
      status: old?.status || 'todo',
      blocker: old?.blocker || '',
      note: task.note || old?.note || '',
      issue: old?.issue || Number(task.issue) || 0,
      assignee: task.assignee || old?.assignee || '',
      branch: task.branch || old?.branch || '',
    };
  }).filter((t) => t.title);
}

async function handleApi(req, res, url) {
  const path = url.pathname;
  const method = req.method;

  // GitHub Webhook：不依赖门户 session，用 HMAC 校验（网关只放行这一个路径）。
  if (path === '/api/github/webhook' && method === 'POST') {
    const raw = await readRawBody(req);
    const secret = await webhookSecret();
    const signature = String(req.headers['x-hub-signature-256'] || '');
    const expected = 'sha256=' + createHmac('sha256', secret).update(raw).digest('hex');
    const ok = signature.length === expected.length && timingSafeEqual(Buffer.from(signature), Buffer.from(expected));
    if (!ok) return sendJson(res, 401, { error: 'bad signature' });
    let payload = null;
    try { payload = JSON.parse(raw.toString('utf8')); } catch { return sendJson(res, 400, { error: 'bad payload' }); }
    const fullName = payload && payload.repository && payload.repository.full_name;
    if (fullName) void syncProjectByRepo(fullName);
    return sendJson(res, 202, { ok: true, event: req.headers['x-github-event'] || '' });
  }

  if (path === '/api/v2/fs/list' && method === 'GET') {
    const root = await resolveFsRoot();
    const requested = url.searchParams.get('path') || root;
    const target = expandPath(requested);
    const real = await realpath(target).catch(() => '');
    if (!real) throw httpError(404, '目录不存在：' + target);
    if (!isInsideRoot(real, root)) throw httpError(400, '只能浏览 ' + root + ' 下的目录');
    const info = await stat(real);
    if (!info.isDirectory()) throw httpError(400, '不是文件夹：' + real);
    const entries = await readdir(real, { withFileTypes: true });
    const dirs = entries
      .filter((e) => e.isDirectory() && !e.name.startsWith('.'))
      .map((e) => ({ name: e.name, path: join(real, e.name) }))
      .sort((a, b) => a.name.localeCompare(b.name, 'zh'));
    return sendJson(res, 200, {
      ok: true,
      root,
      path: real,
      parent: real === root ? null : dirname(real),
      dirs,
    });
  }

  if (path === '/api/v2/fs/mkdir' && method === 'POST') {
    const body = await readBody(req);
    const target = expandPath(body.path);
    if (!target) throw httpError(400, '请填写目录路径');
    const root = await resolveFsRoot();
    await mkdir(target, { recursive: true });
    const real = await realpath(target);
    if (!isInsideRoot(real, root)) throw httpError(400, '只能创建 ' + root + ' 下的目录');
    return sendJson(res, 200, { ok: true, path: real });
  }

  // ── v5 想法验证区 + 设置 ─────────────────────────────────────────
  if (path === '/api/v2/ideas' && method === 'GET') {
    return sendJson(res, 200, { ideas: await listV2Ideas() });
  }

  if (path === '/api/v2/ideas' && method === 'POST') {
    const body = await readBody(req);
    const idea = await createV2Idea({ idea: body.idea, name: body.name });
    return sendJson(res, 201, { ok: true, idea: { id: idea.id, name: idea.name, idea: idea.idea, status: idea.status } });
  }

  if (path === '/api/v2/idea' && method === 'GET') {
    const idea = await requireV2Idea(url.searchParams.get('id'));
    return sendJson(res, 200, { idea, analysis: idea.analysis });
  }

  if (path === '/api/v2/ideas' && method === 'PATCH') {
    const body = await readBody(req);
    const idea = await updateV2Idea(body.idea, { idea: body.ideaText, name: body.name });
    return sendJson(res, 200, { ok: true, idea, analysis: idea.analysis });
  }

  if (path === '/api/v2/ideas/ask' && method === 'POST') {
    const body = await readBody(req);
    const idea = await requireV2Idea(body.idea);
    const ai = await requireV2Ai();
    const job = startJob('v2:idea-ask', async () => {
      const round = Number(body.round) || (idea.qa.length + 1);
      if (round > 5) throw httpError(409, '最多追问 5 轮');
      const res = await ai.askIdea({ idea: idea.idea, name: idea.name, round, previous: idea.qa });
      const saved = await saveV2IdeaQuestions(idea.id, round, res.questions);
      return { questions: res.questions, qa: saved.qa };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/ideas/answers' && method === 'POST') {
    const body = await readBody(req);
    const idea = await requireV2Idea(body.idea);
    const round = Number(body.round) || (idea.qa.length || 1);
    const saved = await saveV2IdeaAnswers(idea.id, round, body.answers);
    return sendJson(res, 200, { ok: true, qa: saved.qa, analysisStale: saved.analysisStale });
  }

  if (path === '/api/v2/ideas/analyze' && method === 'POST') {
    const body = await readBody(req);
    const idea = await requireV2Idea(body.idea);
    const ai = await requireV2Ai();
    const job = startJob('v2:idea', async () => {
      const res = await ai.validateIdea({ idea: idea.idea, name: idea.name, qa: idea.qa });
      await saveV2IdeaAnalysis(idea.id, res.analysis);
      return { analysis: res.analysis };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/ideas/transfer' && method === 'POST') {
    const body = await readBody(req);
    const idea = await requireV2Idea(body.idea);
    if (!idea.analysis) throw httpError(409, '先完成想法验证，再转入主工作区');
    if (idea.projectId) throw httpError(409, '这个想法已经转入主工作区：' + idea.projectId);
    const localPath = body.localPath ? await normalizeLocalPath(body.localPath) : '';
    const doc = await createV2ProjectFromIdea(idea, localPath);
    await markV2IdeaTransferred(idea.id, doc.project.id);
    const boot = await bootstrapGithubProject(doc);
    return sendJson(res, 201, {
      ok: true,
      project: { id: doc.project.id, name: doc.project.name, step: doc.project.step },
      github: boot.github,
      githubError: boot.error,
    });
  }

  if (path === '/api/v2/github/repos' && method === 'GET') {
    const status = await githubStatus();
    if (!status.connected) return sendJson(res, 200, { connected: false, login: null, repos: [] });
    const repos = await listGithubRepos();
    const out = [];
    for (const repo of repos) {
      const existing = await findV2ProjectByGithub(repo.fullName);
      out.push({ ...repo, projectId: existing ? existing.project.id : null });
    }
    return sendJson(res, 200, { connected: true, login: status.login, repos: out });
  }

  async function importGithubOne(fullName) {
    const existing = await findV2ProjectByGithub(fullName);
    if (existing) return { skipped: true, fullName, projectId: existing.project.id, name: existing.project.name };
    const [owner, repo] = fullName.split('/');
    if (!owner || !repo) throw httpError(400, '仓库格式应为 owner/repo');
    const [synced, extras] = await Promise.all([
      syncGithubRepo({ owner, repo }),
      getGithubRepoExtras(fullName),
    ]);
    const doc = await createV2ProjectFromGithub({
      ...synced,
      fullName,
      languages: extras.languages,
      folders: extras.folders,
    });
    void ensureWebhookForDoc(doc).catch(() => {});
    return { skipped: false, fullName, projectId: doc.project.id, name: doc.project.name };
  }

  if (path === '/api/v2/github/import' && method === 'POST') {
    const body = await readBody(req);
    const fullName = String(body.repo || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, '');
    if (!/^[^/]+\/[^/]+$/.test(fullName)) throw httpError(400, '仓库格式应为 owner/repo');
    const result = await importGithubOne(fullName);
    return sendJson(res, result.skipped ? 200 : 201, { ok: true, ...result });
  }

  if (path === '/api/v2/github/import-all' && method === 'POST') {
    const body = await readBody(req);
    const includePrivate = body.includePrivate !== false;
    const includeForks = body.includeForks !== false;
    const job = startJob('v2:import-all', async () => {
      const all = await listGithubRepos();
      const targets = all.filter((r) => !r.archived && (includePrivate || !r.private) && (includeForks || !r.fork));
      const imported = [];
      const skipped = [];
      const failed = [];
      for (let i = 0; i < targets.length; i += 3) {
        const chunk = targets.slice(i, i + 3);
        await Promise.all(chunk.map(async (repo) => {
          try {
            const result = await importGithubOne(repo.fullName);
            if (result.skipped) skipped.push({ fullName: repo.fullName, projectId: result.projectId });
            else imported.push({ fullName: repo.fullName, projectId: result.projectId, name: result.name });
          } catch (err) {
            failed.push({ fullName: repo.fullName, error: err.message });
          }
        }));
      }
      return { total: targets.length, imported, skipped, failed };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/settings' && method === 'GET') {
    const github = await githubStatus();
    if (github.connected) github.webhookUrl = publicBaseUrl() + '/api/github/webhook';
    return sendJson(res, 200, { github });
  }

  if (path === '/api/v2/settings/github' && method === 'POST') {
    const body = await readBody(req);
    const github = await saveGithubToken(body.token);
    return sendJson(res, 200, { ok: true, github });
  }

  if (path === '/api/v2/settings/github' && method === 'DELETE') {
    return sendJson(res, 200, { ok: true, github: await clearGithubToken() });
  }

  // ── v4 工作台：澄清 → 框架 → 架构 → 进度 ─────────────────────────
  if (path === '/api/v2/home' && method === 'GET') {
    return sendJson(res, 200, { projects: await listV2Projects() });
  }

  if (path === '/api/v2/projects' && method === 'POST') {
    const body = await readBody(req);
    const doc = await createV2Project({ idea: body.idea, name: body.name });
    const boot = await bootstrapGithubProject(doc, { privateRepo: body.private !== false });
    return sendJson(res, 201, {
      ok: true,
      project: { id: doc.project.id, name: doc.project.name, step: doc.project.step },
      github: boot.github,
      githubError: boot.error,
    });
  }

  if (path === '/api/v2/project' && method === 'GET') {
    const doc = await requireV2Doc(url.searchParams.get('id'));
    if (doc.github) ensureProjectGithubFresh(doc.project.id).catch(() => {});
    return sendJson(res, 200, v2Payload(doc));
  }

  if (path === '/api/v2/project/github' && method === 'GET') {
    const doc = await requireV2Doc(url.searchParams.get('id'));
    if (doc.github) ensureProjectGithubFresh(doc.project.id).catch(() => {});
    return sendJson(res, 200, { github: doc.github, sync: githubSyncState() });
  }

  if (path === '/api/v2/github/status' && method === 'GET') {
    return sendJson(res, 200, { github: await githubStatus(), sync: githubSyncState() });
  }

  if (path === '/api/v2/github/sync-all' && method === 'POST') {
    const job = startJob('v2:sync-all', () => syncAllGithub('manual'));
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/clarify/ask' && method === 'POST') {
    const body = await readBody(req);
    let doc = await requireV2Doc(body.project);
    const hasAnswers = Array.isArray(body.answers) && body.answers.length > 0;
    if (hasAnswers) doc = await saveV2Answers(doc, body.answers);
    const round = hasAnswers ? doc.clarify.round + 1 : doc.clarify.round;
    const ai = await requireV2Ai();
    const job = startJob('v2:clarify', async () => {
      const res = await ai.askClarify({ idea: doc.project.idea, name: doc.project.name, round, previous: doc.clarify.qa });
      const fresh = await requireV2Doc(doc.project.id);
      const done = Boolean(res.done) || round > 3 || !Array.isArray(res.questions) || res.questions.length === 0;
      fresh.clarify.round = round;
      fresh.clarify.questions = done ? [] : res.questions;
      fresh.clarify.status = done ? 'ready' : 'asking';
      await saveV2Project(fresh);
      return { questions: done ? [] : res.questions, done, note: res.note || '', round };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/clarify/summary' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    const ai = await requireV2Ai();
    const job = startJob('v2:summary', async () => {
      const res = await ai.summarize({ idea: doc.project.idea, name: doc.project.name, qa: doc.clarify.qa });
      const fresh = await requireV2Doc(doc.project.id);
      fresh.clarify.summary = res.summary;
      fresh.clarify.status = 'ready';
      await saveV2Project(fresh);
      return { summary: res.summary };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/clarify/save-summary' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    await saveV2Clarify(doc, { summary: body.summary });
    return sendJson(res, 200, { ok: true, ...v2Payload(await requireV2Doc(doc.project.id)) });
  }

  if (path === '/api/v2/clarify/confirm' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    doc.clarify.status = 'confirmed';
    await saveV2Project(doc);
    const next = await setV2Step(doc, 'framework');
    return sendJson(res, 200, { ok: true, ...v2Payload(next) });
  }

  if (path === '/api/v2/framework/generate' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    const ai = await requireV2Ai();
    const job = startJob('v2:framework', async () => {
      const res = await ai.generateFramework({ idea: doc.project.idea, summary: doc.clarify.summary, instruction: body.instruction || '', constraints: doc.techConstraints || '' });
      res.framework.modules = await fillReviewChecklists(ai, res.framework.modules);
      const fresh = await requireV2Doc(doc.project.id);
      await saveV2Framework(fresh, res.framework);
      return { framework: (await requireV2Doc(doc.project.id)).framework };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/framework/refine' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    const ai = await requireV2Ai();
    const job = startJob('v2:refine', async () => {
      const res = await ai.refineFramework({
        idea: doc.project.idea,
        summary: doc.clarify.summary,
        framework: body.framework || doc.framework,
        instruction: body.instruction || '',
        constraints: doc.techConstraints || '',
      });
      res.framework.modules = await fillReviewChecklists(ai, res.framework.modules);
      const fresh = await requireV2Doc(doc.project.id);
      await saveV2Framework(fresh, res.framework);
      return { framework: (await requireV2Doc(doc.project.id)).framework };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/framework/save' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    await saveV2Framework(doc, body.framework || {});
    return sendJson(res, 200, { ok: true, ...v2Payload(await requireV2Doc(doc.project.id)) });
  }

  if (path === '/api/v2/framework/confirm' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    doc.framework.status = 'confirmed';
    await saveV2Project(doc);
    const next = await setV2Step(doc, 'architecture');
    return sendJson(res, 200, { ok: true, ...v2Payload(next) });
  }

  if (path === '/api/v2/architecture/generate' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    const ai = await requireV2Ai();
    const job = startJob('v2:architecture', async () => {
      const res = await ai.generateArchitecture({
        idea: doc.project.idea,
        summary: doc.clarify.summary,
        framework: doc.framework,
        instruction: body.instruction || '',
      });
      const fresh = await requireV2Doc(doc.project.id);
      await saveV2Architecture(fresh, res.architecture);
      return { architecture: (await requireV2Doc(doc.project.id)).architecture };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/architecture/refine' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    const ai = await requireV2Ai();
    const job = startJob('v2:architecture-refine', async () => {
      const res = await ai.refineArchitecture({
        idea: doc.project.idea,
        summary: doc.clarify.summary,
        framework: doc.framework,
        architecture: body.architecture || doc.architecture,
        instruction: body.instruction || '',
      });
      const fresh = await requireV2Doc(doc.project.id);
      await saveV2Architecture(fresh, res.architecture);
      return { architecture: (await requireV2Doc(doc.project.id)).architecture };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/architecture/save' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    await saveV2Architecture(doc, body.architecture || {});
    return sendJson(res, 200, { ok: true, ...v2Payload(await requireV2Doc(doc.project.id)) });
  }

  if (path === '/api/v2/architecture/confirm' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    doc.architecture.status = 'confirmed';
    await saveV2Project(doc);
    let warning = null;
    if (!doc.github) {
      const status = await githubStatus();
      if (status.connected) {
        try {
          const repo = await createGithubRepo({ name: repoNameFrom(doc.project.name, 'weft-' + doc.project.id.slice(0, 8)), privateRepo: true, description: doc.project.idea });
          doc.github = repo;
          await saveV2Github(doc, repo);
          void ensureWebhookForDoc(doc).catch(() => {});
          try {
            await putGithubFile(repo.fullName, 'README.md', renderProjectReadme(doc), 'chore: init from Weft');
          } catch {
            /* 不阻塞 */
          }
        } catch (err) {
          warning = '仓库没有创建成功：' + err.message;
        }
      }
    }
    const next = await setV2Step(doc, 'progress');
    return sendJson(res, 200, { ok: true, githubWarning: warning, ...v2Payload(next) });
  }

  if (path === '/api/v2/project/github/create' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    if (doc.github) return sendJson(res, 409, { error: '这个项目已经关联仓库：' + doc.github.fullName });
    const repo = await createGithubRepo({
      name: repoNameFrom(body.name || doc.project.name, 'weft-' + doc.project.id.slice(0, 8)),
      privateRepo: body.private !== false,
      description: doc.project.idea,
    });
    const next = await saveV2Github(doc, repo);
    return sendJson(res, 200, { ok: true, github: next.github });
  }

  if (path === '/api/v2/project/github/link' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    const fullName = String(body.repo || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, '');
    if (!/^[^/]+\/[^/]+$/.test(fullName)) throw httpError(400, '仓库格式应为 owner/repo');
    const repo = await getGithubRepo(fullName);
    const next = await saveV2Github(doc, repo);
    return sendJson(res, 200, { ok: true, github: next.github });
  }

  if (path === '/api/v2/project/github/sync' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    if (!doc.github) throw httpError(400, '这个项目还没有关联仓库');
    const repo = await syncGithubRepo(doc.github);
    const next = await saveV2Github(doc, repo);
    return sendJson(res, 200, { ok: true, github: next.github });
  }

  if (path === '/api/v2/project/github/issues' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    if (!doc.github) throw httpError(400, '这个项目还没有关联仓库');
    const created = [];
    for (const task of doc.framework.tasks || []) {
      if (task.issue) continue;
      const issue = await createGithubIssue(doc.github.fullName, {
        title: task.title,
        body: '来自 Weft 任务 ' + task.id + '：' + task.title + (task.note ? '\n\n' + task.note : ''),
      });
      task.issue = issue.number;
      created.push({ taskId: task.id, number: issue.number, url: issue.url });
    }
    await saveV2Project(doc);
    return sendJson(res, 200, { ok: true, created, tasks: doc.framework.tasks });
  }

  if (path === '/api/v2/project/scaffold/files' && method === 'GET') {
    const doc = await requireV2Doc(url.searchParams.get('id'));
    if (!doc.scaffold) throw httpError(404, '这个项目还没有生成初版框架');
    return sendJson(res, 200, {
      ok: true,
      scaffold: {
        branch: doc.scaffold.branch,
        pr: doc.scaffold.pr,
        prUrl: doc.scaffold.prUrl,
        commit: doc.scaffold.commit,
        commitUrl: doc.scaffold.commitUrl,
        files: doc.scaffold.files,
        testCommand: doc.scaffold.testCommand,
        notes: doc.scaffold.notes,
      },
      files: doc.scaffold.fileMap || [],
    });
  }

  if (path === '/api/v2/project/scaffold' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    if (!doc.github) throw httpError(400, '这个项目还没有关联 GitHub 仓库');
    if (doc.scaffold && !body.force) throw httpError(409, '初版框架已经生成过；如需重建请传 force=true');
    const ai = await requireV2Ai();
    const job = startJob('v2:scaffold', async () => {
      const fresh = await requireV2Doc(doc.project.id);
      const tree = await getGithubRepoTree(fresh.github.fullName, fresh.github.defaultBranch || 'main');
      const allowed = new Set(['README.md', 'readme.md', 'LICENSE', 'LICENSE.md', '.gitignore']);
      const existing = tree.filter((x) => x.type === 'blob' && !allowed.has(x.path));
      if (existing.length && !body.force) {
        throw httpError(409, '仓库里已经有代码文件，不能自动生成初版框架');
      }
      const res = await ai.generateScaffold({
        idea: fresh.project.idea,
        summary: fresh.clarify.summary,
        framework: fresh.framework,
        architecture: fresh.architecture,
        constraints: fresh.techConstraints || '',
      });
      const base = fresh.github.defaultBranch || 'main';
      const branch = 'weft/scaffold-' + Date.now().toString(36);
      const baseSha = await getGithubBranchSha(fresh.github.fullName, base);
      await createGithubBranch(fresh.github.fullName, branch, baseSha);
      const commit = await commitGithubFiles(
        fresh.github.fullName,
        res.scaffold.files,
        'chore: initial scaffold from Weft',
        branch
      );
      const pr = await createGithubPullRequest(fresh.github.fullName, {
        title: 'chore: initial scaffold from Weft',
        body: '由 Weft 根据框架与架构生成的初版代码骨架。\n\n- 文件数：' + res.scaffold.files.length + '\n- 测试命令：' + res.scaffold.testCommand + '\n\n' + res.scaffold.notes,
        head: branch,
        base,
      });
      const latest = await requireV2Doc(doc.project.id);
      latest.scaffold = {
        status: 'pr_open',
        at: new Date().toISOString(),
        branch,
        pr: pr.number,
        prUrl: pr.url,
        commit: String(commit.sha || '').slice(0, 7),
        commitUrl: commit.url || ('https://github.com/' + fresh.github.fullName + '/commit/' + commit.sha),
        files: res.scaffold.files.length,
        testCommand: res.scaffold.testCommand,
        notes: res.scaffold.notes,
        fileMap: res.scaffold.files.map((f) => ({ path: f.path, content: f.content })),
      };
      if (latest.project.localPath) {
        const local = await writeScaffoldLocal(latest.project.localPath, res.scaffold.files).catch((err) => ({ written: 0, note: '写入本地失败：' + err.message }));
        latest.scaffold.localFiles = local.written;
        latest.scaffold.localNote = local.note;
      }
      await saveV2Project(latest);
      return { scaffold: latest.scaffold, analysis: res.scaffold.notes };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/project/constraints' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    doc.techConstraints = String(body.techConstraints || '').slice(0, 2000);
    await saveV2Project(doc);
    return sendJson(res, 200, { ok: true, techConstraints: doc.techConstraints });
  }

  if (path === '/api/v2/project/team' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    const members = (Array.isArray(body.members) ? body.members : [])
      .map((m) => ({ name: String(m.name || '').trim(), role: String(m.role || '').trim(), modules: (Array.isArray(m.modules) ? m.modules : []).map(String) }))
      .filter((m) => m.name);
    const reviewer = String(body.reviewer || '').trim();
    const owner = String(body.owner || '').trim();
    if (reviewer && !members.some((m) => m.name === reviewer)) throw httpError(400, '人工复核员必须是团队成员');
    if (owner && !members.some((m) => m.name === owner)) throw httpError(400, '项目负责人必须是团队成员');
    doc.team = { members, description: String(body.description || '').trim(), reviewer, owner, updatedAt: new Date().toISOString() };
    const next = await saveV2Project(doc);
    return sendJson(res, 200, { ok: true, team: next.team, ...v2Payload(next) });
  }

  if (path === '/api/v2/project/assign-tasks' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    if (!doc.team || !doc.team.members.length) throw httpError(400, '先在团队面板里添加成员');
    if (!doc.framework.tasks.length) throw httpError(400, '还没有任务可以分配');
    const ai = await requireV2Ai();
    const job = startJob('v2:assign-tasks', async () => {
      const fresh = await requireV2Doc(doc.project.id);
      const res = await ai.assignTasks({
        modules: fresh.framework.modules,
        team: fresh.team,
        tasks: fresh.framework.tasks,
      });
      const byId = new Map(fresh.framework.tasks.map((t) => [t.id, t]));
      for (const item of res.assignments || []) {
        const task = byId.get(item.taskId);
        if (task) task.assignee = item.assignee;
      }
      await saveV2Project(fresh);
      return { assignments: res.assignments, tasks: (await requireV2Doc(doc.project.id)).framework.tasks };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/project/plan-tasks' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    if (!doc.team || !doc.team.members.length) throw httpError(400, '先在团队面板里添加成员');
    const ai = await requireV2Ai();
    const job = startJob('v2:plan-tasks', async () => {
      const fresh = await requireV2Doc(doc.project.id);
      const res = await ai.planTasks({
        modules: fresh.framework.modules,
        team: fresh.team,
        existingTasks: fresh.framework.tasks,
        instruction: body.instruction || '',
      });
      const draftTasks = normalizePlannedTasks(fresh, res.tasks);
      fresh.framework.modules = await fillReviewChecklists(ai, fresh.framework.modules);
      fresh.taskPlanDraft = { at: new Date().toISOString(), instruction: body.instruction || '', tasks: draftTasks };
      await saveV2Project(fresh);
      return { draft: fresh.taskPlanDraft };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/project/plan-tasks/apply' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    const raw = Array.isArray(body.tasks) ? body.tasks : (doc.taskPlanDraft && doc.taskPlanDraft.tasks);
    if (!raw || !raw.length) throw httpError(400, '没有可应用的任务草稿');
    doc.framework.tasks = normalizePlannedTasks(doc, raw);
    doc.taskPlanDraft = null;
    await saveV2Project(doc);
    return sendJson(res, 200, { ok: true, ...v2Payload(await requireV2Doc(doc.project.id)) });
  }

  if (path === '/api/v2/project/plan-tasks/discard' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    doc.taskPlanDraft = null;
    await saveV2Project(doc);
    return sendJson(res, 200, { ok: true, ...v2Payload(await requireV2Doc(doc.project.id)) });
  }

  if (path === '/api/v2/project/scenarios/generate' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    const ai = await requireV2Ai();
    const job = startJob('v2:scenarios', async () => {
      const fresh = await requireV2Doc(doc.project.id);
      const res = await ai.suggestScenarios({
        idea: fresh.project.idea,
        summary: fresh.clarify.summary,
        modules: fresh.framework.modules,
        existing: fresh.scenarios,
      });
      const byName = new Map((fresh.framework.modules || []).map((m) => [String(m.name).toLowerCase(), m.id]));
      const byId = new Set((fresh.framework.modules || []).map((m) => m.id));
      const scenarios = (res.scenarios || []).map((s, i) => ({
        id: s.id || 'SC' + (i + 1),
        title: s.title,
        description: s.description,
        module: byId.has(s.module) ? s.module : (byName.get(String(s.module).toLowerCase()) || ''),
        priority: s.priority === 'P0' ? 'P0' : 'P1',
      }));
      fresh.scenarioDraft = { at: new Date().toISOString(), instruction: body.instruction || '', scenarios };
      await saveV2Project(fresh);
      return { draft: fresh.scenarioDraft };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/project/scenarios/apply' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    const raw = Array.isArray(body.scenarios) ? body.scenarios : (doc.scenarioDraft && doc.scenarioDraft.scenarios);
    if (!raw || !raw.length) throw httpError(400, '没有可应用的场景草稿');
    const normalized = raw.map((s, i) => ({ id: s.id || 'SC' + (i + 1), title: String(s.title || ''), description: String(s.description || ''), module: String(s.module || ''), priority: s.priority === 'P0' ? 'P0' : 'P1' })).filter((s) => s.title);
    if (body.mode === 'replace') {
      doc.scenarios = normalized;
    } else {
      const existing = doc.scenarios || [];
      const titles = new Set(existing.map((s) => String(s.title).trim().toLowerCase()));
      const appended = normalized.filter((s) => !titles.has(String(s.title).trim().toLowerCase())).map((s, i) => ({ ...s, id: 'SC' + (existing.length + i + 1) }));
      doc.scenarios = existing.concat(appended);
    }
    doc.scenarioDraft = null;
    await saveV2Project(doc);
    return sendJson(res, 200, { ok: true, ...v2Payload(await requireV2Doc(doc.project.id)) });
  }

  if (path === '/api/v2/project/scenarios/discard' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    doc.scenarioDraft = null;
    await saveV2Project(doc);
    return sendJson(res, 200, { ok: true, ...v2Payload(await requireV2Doc(doc.project.id)) });
  }

  if (path === '/api/v2/project/scenarios/save' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    doc.scenarios = (Array.isArray(body.scenarios) ? body.scenarios : []).map((s, i) => ({ id: s.id || 'SC' + (i + 1), title: String(s.title || ''), description: String(s.description || ''), module: String(s.module || ''), priority: s.priority === 'P0' ? 'P0' : 'P1' })).filter((s) => s.title);
    await saveV2Project(doc);
    return sendJson(res, 200, { ok: true, ...v2Payload(await requireV2Doc(doc.project.id)) });
  }

  if (path === '/api/v2/project/review' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    if (!doc.github) throw httpError(400, '这个项目还没有关联 GitHub 仓库');
    let base = body.base || doc.github.defaultBranch || 'main';
    let branch = body.branch || '';
    let prNumber = Number(body.pr) || 0;
    let prInfo = null;
    if (prNumber) {
      prInfo = await getGithubPullRequest(doc.github.fullName, prNumber);
      branch = prInfo.head;
      base = prInfo.base || base;
    } else {
      branch = branch || (doc.github.branches || []).map((b) => b.name).find((n) => n !== base);
      if (!branch) throw httpError(400, '没有可审核的 feature 分支');
      if (branch === base) throw httpError(400, '请选择与默认分支不同的分支');
    }
    const ai = await requireV2Ai();
    const job = startJob('v2:review', async () => {
      const fresh = await requireV2Doc(doc.project.id);
      const compare = await compareGithubBranches(fresh.github.fullName, base, branch);
      if (!compare.files.length && compare.aheadBy === 0) throw httpError(400, '这个分支与 ' + base + ' 没有差异');
      const diff = compare.files.map((f) => {
        return '### ' + f.filename + ' (' + f.status + ', +' + f.additions + ' -' + f.deletions + ')\n' + f.patch;
      }).join('\n\n').slice(0, 60000);
      const res = await ai.reviewCode({
        repo: fresh.github.fullName,
        branch,
        base,
        diff,
        framework: fresh.framework,
        architecture: fresh.architecture,
      });
      const latest = await requireV2Doc(doc.project.id);
      const review = {
        id: 'rv_' + Math.random().toString(36).slice(2, 8),
        at: new Date().toISOString(),
        branch,
        base,
        verdict: res.review.verdict,
        summary: res.review.summary,
        findings: (res.review.findings || []).slice(0, 20),
        stats: { files: compare.files.length, additions: compare.files.reduce((n, f) => n + f.additions, 0), deletions: compare.files.reduce((n, f) => n + f.deletions, 0) },
        commit: compare.commits.length ? compare.commits[compare.commits.length - 1].sha : null,
        pr: prNumber,
        prUrl: prInfo ? prInfo.url : '',
        status: 'ai_review',
        human: null,
        mergedAt: null,
        mergeCommit: '',
      };
      latest.reviews = [review, ...(latest.reviews || [])].slice(0, 20);
      await saveV2Project(latest);
      return { review };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/project/review/human' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    const review = (doc.reviews || []).find((r) => r.id === body.review);
    if (!review) throw httpError(404, '审核记录不存在');
    if (body.approved && review.verdict !== 'pass') throw httpError(409, 'AI 审核未通过，不能人工通过；请先返修');
    const reviewer = (doc.team && doc.team.reviewer) || '';
    const by = String(body.by || reviewer || '负责人');
    if (reviewer && String(body.by || '') && String(body.by) !== reviewer) throw httpError(409, '人工复核员是团队成员说明里指定的：' + reviewer);
    review.human = { approved: Boolean(body.approved), by, at: new Date().toISOString(), note: String(body.note || '') };
    review.status = body.approved ? 'approved' : 'ai_review';
    const next = await saveV2Project(doc);
    return sendJson(res, 200, { ok: true, review: (next.reviews || []).find((r) => r.id === review.id), ...v2Payload(next) });
  }

  if (path === '/api/v2/project/review/merge' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    const review = (doc.reviews || []).find((r) => r.id === body.review);
    if (!review) throw httpError(404, '审核记录不存在');
    if (!review.pr) throw httpError(400, '这条审核没有关联 PR');
    if (review.verdict !== 'pass') throw httpError(409, 'AI 审核未通过，不能合并');
    if (!review.human || !review.human.approved) throw httpError(409, '还没人工复核通过，不能合并');
    if (!doc.github) throw httpError(400, '没有关联仓库');
    const result = await mergeGithubPullRequest(doc.github.fullName, review.pr, 'merge');
    if (!result.merged) throw httpError(409, result.message || 'GitHub 合并失败');
    review.status = 'merged';
    review.mergedAt = new Date().toISOString();
    review.mergeCommit = result.sha;
    const next = await saveV2Project(doc);
    return sendJson(res, 200, { ok: true, merged: result, ...v2Payload(next) });
  }

  if (path === '/api/v2/project/analyze-repo' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    if (!doc.github) throw httpError(400, '这个项目还没有关联 GitHub 仓库');
    const ai = await requireV2Ai();
    const job = startJob('v2:analyze-repo', async () => {
      const fresh = await requireV2Doc(doc.project.id);
      const [tree, readme] = await Promise.all([
        getGithubRepoTree(fresh.github.fullName, fresh.github.defaultBranch || 'main'),
        getGithubReadme(fresh.github.fullName),
      ]);
      const languages = Object.fromEntries((fresh.framework.tech || []).map((t) => [t.name, 1]));
      const res = await ai.analyzeRepository({
        repo: fresh.github.fullName,
        tree,
        readme,
        languages,
        existing: {
          modules: fresh.framework.modules,
          interfaces: fresh.framework.interfaces,
          tasks: fresh.framework.tasks,
        },
      });
      const analysis = res.analysis;
      const oldModules = fresh.framework.modules || [];
      const oldNameToId = new Map(oldModules.map((m) => [String(m.name).toLowerCase(), m.id]));
      const usedIds = new Set(oldModules.map((m) => m.id));
      const modules = analysis.modules.map((m, i) => {
        const match = oldNameToId.get(String(m.name).toLowerCase());
        let id = match || 'M' + (i + 1);
        while (!match && usedIds.has(id)) id = 'M' + (i + 1 + usedIds.size);
        usedIds.add(id);
        return { id, name: m.name, responsibility: m.responsibility, outOfScope: m.outOfScope || [] };
      });
      const moduleIds = new Set(modules.map((m) => m.id));
      const firstId = modules[0] ? modules[0].id : '';
      const oldIdToNew = new Map();
      for (const old of oldModules) {
        const match = modules.find((m) => String(m.name).toLowerCase() === String(old.name).toLowerCase());
        if (match) oldIdToNew.set(old.id, match.id);
      }
      fresh.framework.modules = await fillReviewChecklists(ai, modules);
      fresh.framework.tech = analysis.tech;
      fresh.framework.interfaces = (fresh.framework.interfaces || []).map((it) => ({
        ...it,
        module: moduleIds.has(it.module) ? it.module : (oldIdToNew.get(it.module) || firstId),
      }));
      fresh.framework.tasks = (fresh.framework.tasks || []).map((t) => ({
        ...t,
        module: moduleIds.has(t.module) ? t.module : (oldIdToNew.get(t.module) || firstId),
      }));
      fresh.framework.status = 'draft';
      fresh.architecture = {
        layers: analysis.layers,
        folders: analysis.folders,
        decisions: analysis.decisions,
        status: 'draft',
      };
      if (Array.isArray(analysis.scenarios) && analysis.scenarios.length) {
        const scenarioNameToId = new Map(modules.map((m) => [String(m.name).toLowerCase(), m.id]));
        fresh.scenarioDraft = {
          at: new Date().toISOString(),
          instruction: '来自仓库代码分析',
          scenarios: analysis.scenarios.map((s, i) => ({
            id: 'SC' + (i + 1),
            title: s.title,
            description: s.description,
            module: scenarioNameToId.get(String(s.module).toLowerCase()) || '',
            priority: s.priority === 'P0' ? 'P0' : 'P1',
          })),
        };
      }
      await saveV2Project(fresh);
      return { analysis, framework: (await requireV2Doc(doc.project.id)).framework, architecture: (await requireV2Doc(doc.project.id)).architecture };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/progress/save' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    const next = await saveV2Tasks(doc, body.tasks || []);
    return sendJson(res, 200, { ok: true, ...v2Payload(next) });
  }

  if (path === '/api/v2/progress/advice' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    const ai = await requireV2Ai();
    const job = startJob('v2:advice', async () => {
      const github = doc.github ? {
        repo: doc.github.fullName,
        commits: (doc.github.commits || []).slice(0, 5),
        pulls: (doc.github.pulls || []).slice(0, 5),
      } : null;
      const res = await ai.adviseProgress({ idea: doc.project.idea, summary: doc.clarify.summary, framework: doc.framework, github });
      const fresh = await requireV2Doc(doc.project.id);
      fresh.progress.advice = { at: new Date().toISOString(), items: res.advice.items || [], risks: res.advice.risks || [] };
      await saveV2Project(fresh);
      return { advice: fresh.progress.advice };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  // ── v3 工作区：主页 + 四阶段（基准版 / 修改版） ──────────────────
  if (path === '/api/home' && method === 'GET') {
    return sendJson(res, 200, homePayload(await listDocs()));
  }

  if (path === '/api/project' && method === 'GET') {
    const doc = await requireDoc(url.searchParams.get('id'));
    return sendJson(res, 200, projectPayload(doc));
  }

  if (path === '/api/project/draft' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireDoc(body.project);
    await saveDraft(doc, body.node, body.draft);
    return sendJson(res, 200, { ok: true, ...projectPayload(doc) });
  }

  if (path === '/api/project/discard' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireDoc(body.project);
    await discardDraft(doc, body.node);
    return sendJson(res, 200, { ok: true, ...projectPayload(doc) });
  }

  if (path === '/api/project/promote' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireDoc(body.project);
    await promoteDraft(doc, body.node);
    return sendJson(res, 200, { ok: true, ...projectPayload(doc) });
  }

  if (path === '/api/project/refine' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireDoc(body.project);
    const node = String(body.node || '');
    if (!['node1', 'node2', 'node3', 'node4'].includes(node)) throw httpError(400, '未知阶段：' + node);
    const fresh0 = await requireDoc(doc.project.id);
    const nodes = ['node1', 'node2', 'node3', 'node4'];
    const index = nodes.indexOf(node);
    if (index > 0 && !fresh0.stages[nodes[index - 1]].baseline) {
      throw httpError(409, '上一阶段还没有基准版，先把它定下来');
    }
    if (body.draft) await saveDraft(fresh0, node, body.draft);
    let fresh = await requireDoc(doc.project.id);
    // 没有修改版时，AI 可以基于基准版（或空模板）直接产出一份修改版。
    if (!fresh.stages[node].draft) {
      await saveDraft(fresh, node, fresh.stages[node].baseline || {});
      fresh = await requireDoc(doc.project.id);
    }
    const currentDraft = fresh.stages[node].draft;
    if (!currentDraft) throw httpError(409, '请先创建修改版，再让 AI 完善');
    const mod = await requireAi();
    if (typeof mod.refineStage !== 'function') throw httpError(503, 'AI 精修能力尚未就绪');
    const seed = seedFromDoc(fresh);
    const idea = fresh.project.idea || seed.node1.idea || '';
    const instruction = typeof body.instruction === 'string' ? body.instruction.trim().slice(0, 500) : '';
    const job = startJob('refine:' + node, async () => {
      const result = await mod.refineStage({ node, idea, seed, draft: currentDraft, instruction });
      const latest = await requireDoc(doc.project.id);
      await saveDraft(latest, node, result.draft);
      return { node, draft: result.draft, usage: result.usage, model: result.model };
    });
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/projects' && method === 'POST') {
    const body = await readBody(req);
    const doc = await createDoc({ idea: body.idea, name: body.name });
    return sendJson(res, 201, { ok: true, project: { id: doc.project.id, name: doc.project.name } });
  }

  if (path === '/api/projects' && method === 'GET') {
    return sendJson(res, 200, await listProjects());
  }

  if (path === '/api/report' && method === 'GET') {
    const project = await resolveProject(url.searchParams.get('project'));
    return sendJson(res, 200, { ...buildReport(project.seed), meta: projectMeta(project) });
  }

  if (path === '/api/graph' && method === 'GET') {
    const project = await resolveProject(url.searchParams.get('project'));
    return sendJson(res, 200, { ...buildGraph(project.seed), meta: projectMeta(project) });
  }

  if (path === '/api/trace' && method === 'GET') {
    const project = await resolveProject(url.searchParams.get('project'));
    const id = url.searchParams.get('id');
    if (!id) throw httpError(400, '缺少 id 参数');
    const entity = traceEntity(makeProject(project.seed), id);
    if (!entity) throw httpError(404, '图谱中找不到：' + id);
    return sendJson(res, 200, { ...entity, meta: projectMeta(project) });
  }

  if (path === '/api/check' && method === 'GET') {
    const project = await resolveProject(url.searchParams.get('project'));
    const report = buildReport(project.seed);
    return sendJson(res, report.check.ok ? 200 : 422, {
      ok: report.check.ok,
      ...report.check,
      integrity: report.integrity,
      project: report.project.id,
      meta: projectMeta(project),
    });
  }

  if (path === '/api/attribution/link' && method === 'POST') {
    const body = await readBody(req);
    const project = await resolveProject(body.project || url.searchParams.get('project'));
    const result = await addManualLink({
      projectId: project.id,
      sha: body.sha,
      task: body.task,
      reason: body.reason,
      by: body.by,
    });
    const report = buildReport((await resolveProject(project.id)).seed);
    return sendJson(res, 200, { ok: true, link: result.link, attribution: report.attribution });
  }

  if (path === '/api/ai/jobs' && method === 'POST') {
    const body = await readBody(req);
    const kind = String(body.kind || '').trim();
    requireIdea(body.idea);
    const mod = await requireAi();
    const idea = String(body.idea).trim();
    if (kind === 'idea') {
      const job = startJob(kind, () => mod.generateNode1({ idea }));
      return sendJson(res, 202, { ok: true, job: readJob(job.id) });
    }
    if (kind === 'scenarios') {
      if (!body.node1) throw httpError(400, '缺少 node1');
      const job = startJob(kind, () => mod.generateNode2({ idea, node1: body.node1 }));
      return sendJson(res, 202, { ok: true, job: readJob(job.id) });
    }
    if (kind === 'contracts') {
      if (!body.node1 || !body.node2) throw httpError(400, '缺少 node1 / node2');
      const job = startJob(kind, () => mod.generateNode3({ idea, node1: body.node1, node2: body.node2 }));
      return sendJson(res, 202, { ok: true, job: readJob(job.id) });
    }
    throw httpError(400, '未知任务类型：' + kind);
  }

  if (path.startsWith('/api/ai/jobs/') && method === 'GET') {
    const id = path.slice('/api/ai/jobs/'.length);
    return sendJson(res, 200, { ok: true, job: readJob(id) });
  }

  if (path === '/api/ai/status' && method === 'GET') {
    const mod = await loadAi();
    if (mod.__error) {
      aiModulePromise = null;
      return sendJson(res, 200, { configured: false, model: null, error: 'AI 生成层未就绪' });
    }
    return sendJson(res, 200, { ...mod.aiStatus(), keyPresent: aiConfigured() });
  }

  if (path === '/api/ai/idea' && method === 'POST') {
    const body = await readBody(req);
    requireIdea(body.idea);
    const mod = await requireAi();
    const result = await mod.generateNode1({ idea: String(body.idea).trim() });
    return sendJson(res, 200, { ok: true, stage: 'node1', ...result });
  }

  if (path === '/api/ai/scenarios' && method === 'POST') {
    const body = await readBody(req);
    requireIdea(body.idea);
    if (!body.node1) throw httpError(400, '缺少 node1（先做节点一）');
    const mod = await requireAi();
    const result = await mod.generateNode2({ idea: String(body.idea).trim(), node1: body.node1 });
    return sendJson(res, 200, { ok: true, stage: 'node2', ...result });
  }

  if (path === '/api/ai/contracts' && method === 'POST') {
    const body = await readBody(req);
    requireIdea(body.idea);
    if (!body.node1 || !body.node2) throw httpError(400, '缺少 node1 / node2（先做前两关）');
    const mod = await requireAi();
    const result = await mod.generateNode3({ idea: String(body.idea).trim(), node1: body.node1, node2: body.node2 });
    return sendJson(res, 200, { ok: true, stage: 'node3', ...result });
  }

  throw httpError(404, '未知接口：' + path);
}

async function requireDoc(id) {
  if (!id) throw httpError(400, '缺少 project 参数');
  const doc = await readDoc(id);
  if (!doc) throw httpError(404, '项目不存在：' + id);
  return doc;
}

function requireIdea(idea) {
  if (!idea || typeof idea !== 'string' || idea.trim().length < 8) {
    throw httpError(400, '请用一句话说清「要做成什么」（至少 8 个字）');
  }
}

// ── 静态资源 ─────────────────────────────────────────────────────
async function serveStatic(req, res, url) {
  const path = url.pathname === '/' ? '/index.html' : url.pathname;
  const file = resolve(PUBLIC, '.' + path);
  if (file !== resolve(PUBLIC) && !file.startsWith(resolve(PUBLIC) + sep)) {
    throw httpError(403, 'forbidden');
  }
  try {
    const body = await readFile(file);
    return send(res, 200, body, MIME[extname(file)] || 'application/octet-stream');
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    // 前端是单页应用：未知路径回落到 index.html
    if (!extname(path)) {
      const html = await readFile(join(PUBLIC, 'index.html'));
      return send(res, 200, html, MIME['.html']);
    }
    throw httpError(404, 'not found: ' + path);
  }
}

// ── 服务 ─────────────────────────────────────────────────────────
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  try {
    if (url.pathname === '/healthz') {
      return sendJson(res, 200, { ok: true, app: 'weft', version: VERSION, ai: { configured: aiConfigured() } });
    }
    if (url.pathname.startsWith('/api/')) return await handleApi(req, res, url);
    return await serveStatic(req, res, url);
  } catch (err) {
    const status = Number(err && err.status) || 500;
    const payload = { error: String((err && err.message) || err) };
    if (err && err.detail) payload.detail = err.detail;
    if (status >= 500) console.error('[weft]', req.method, url.pathname, err);
    return sendJson(res, status, payload);
  }
});

server.requestTimeout = 300000;
server.headersTimeout = 60000;

export function startServer() {
  const port = Number(process.env.PORT || 3410);
  const host = process.env.HOST || '127.0.0.1';
  const interval = Number(process.env.LOOM_GITHUB_SYNC_MS || 60 * 1000);
  startAutoSync(interval > 0 ? interval : 60 * 1000);
  server.listen(port, host, () => {
    console.log('织序 Weft  http://' + host + ':' + port);
    console.log('  /api/report   四关判据与进度');
    console.log('  /api/graph    规格图谱与追溯');
    console.log('  /api/ai/*     DeepSeek 生成层' + (aiConfigured() ? '' : '（未配置 key）'));
    console.log('  /healthz      健康检查');
  });
  return server;
}

if (process.argv[1] && process.argv[1].endsWith('server/index.mjs')) startServer();
