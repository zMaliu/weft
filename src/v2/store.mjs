// Loom v4 工作区：一个项目 = 澄清（clarify）→ 框架（framework）→ 进度（progress）。
// 只保留一份当前数据 + 一份草稿状态；AI 只写草稿，人确认后才进入下一步。
// 存储：data/v2/projects/<id>.json。

import { readFile, writeFile, readdir, mkdir, rename, unlink } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { backup, snapshot } from './history.mjs';
import { planningFields, trackBoard,validateGraph } from './planning.mjs';
import { deliveryContext, recordDelivery } from './delivery.mjs';
import {baselineChanges,pullBaseline,reviewFreshness} from './delivery-review.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '..', '..');
export const V2_DIR = process.env.LOOM_V2_DATA_DIR || join(APP, 'data/v2/projects');
export const IDEA_DIR = process.env.LOOM_V2_IDEA_DIR || join(APP, 'data/v2/ideas');
export const AGENT_DIR = join(V2_DIR,'..','agent');
const bootTime = Date.now() - process.uptime() * 1000;
const STEPS = ['clarify', 'framework', 'architecture', 'progress'];

const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const nowIso = () => new Date().toISOString();
const clone = (x) => JSON.parse(JSON.stringify(x));
const arr = (x) => (Array.isArray(x) ? x : []);
const str = (x) => (typeof x === 'string' ? x.trim() : '');

export function v2Error(status, message, detail) {
  const err = new Error(message);
  err.status = status;
  if (detail) err.detail = detail;
  return err;
}

export function emptyProjectDoc({ idea, name }) {
  const at = nowIso();
  const id = 'p_' + randomBytes(4).toString('hex');
  const text = str(idea);
  return {
    schemaVersion: 2,
    project: {
      id,
      name: str(name) || text.slice(0, 14) || '未命名项目',
      idea: text,
      createdAt: at,
      updatedAt: at,
      step: 'clarify',
      origin: { kind: 'direct' },
      localPath: '',
    },
    clarify: {
      round: 1,
      questions: [],
      qa: [],
      summary: null,
      status: 'asking',
    },
    framework: {
      modules: [],
      tech: [],
      interfaces: [],
      tasks: [],
      status: 'empty',
    },
    architecture: {
      layers: [],
      folders: [],
      decisions: [],
      status: 'empty',
    },
    github: null,
    workspace: { enabled: false, status: 'not_initialized', branch: '', dirty: false, ahead: 0, behind: 0, syncedAt: null, message: '' },
    progress: {
      decisions: [],
      advice: null,
    },
  };
}

function normalizeDoc(raw) {
  if (!raw || typeof raw !== 'object' || !raw.project || !raw.project.id) {
    throw v2Error(422, '项目数据不完整');
  }
  const known = new Set([
    'schemaVersion', 'project', 'clarify', 'framework', 'architecture', 'github', 'workspace',
    'techConstraints', 'team', 'scenarios', 'scenarioDraft', 'taskPlanDraft', 'scaffold', 'reviews', 'progress',
  ]);
  const extensions = Object.fromEntries(Object.entries(raw).filter(([key]) => !known.has(key)));
  const doc = {
    ...extensions,
    schemaVersion: raw.schemaVersion === 2 ? 2 : 1,
    project: {
      id: raw.project.id,
      name: str(raw.project.name) || '未命名项目',
      idea: str(raw.project.idea),
      createdAt: raw.project.createdAt || nowIso(),
      updatedAt: raw.project.updatedAt || nowIso(),
      step: STEPS.includes(raw.project.step) ? raw.project.step : 'clarify',
      localPath: str(raw.project.localPath),
      archived: Boolean(raw.project.archived),
      archivedAt: str(raw.project.archivedAt) || null,
      origin: raw.project.origin && typeof raw.project.origin === 'object'
        ? {
            kind: ['idea', 'github'].includes(raw.project.origin.kind) ? raw.project.origin.kind : 'direct',
            ideaId: str(raw.project.origin.ideaId) || undefined,
            repo: str(raw.project.origin.repo) || undefined,
          }
        : { kind: 'direct' },
    },
    clarify: {
      round: Number(raw.clarify?.round) || 1,
      questions: arr(raw.clarify?.questions).map((q, i) => ({
        id: str(q.id) || 'Q' + (i + 1),
        q: str(q.q),
        why: str(q.why),
        options: arr(q.options).map(str).filter(Boolean),
        answer: str(q.answer),
      })),
      qa: arr(raw.clarify?.qa).map((x) => ({ q: str(x.q), a: str(x.a) })).filter((x) => x.q && x.a),
      summary: raw.clarify?.summary ? normalizeSummary(raw.clarify.summary) : null,
      status: ['asking', 'ready', 'confirmed'].includes(raw.clarify?.status) ? raw.clarify.status : 'asking',
    },
    framework: normalizeFramework(raw.framework || {}),
    architecture: normalizeArchitecture(raw.architecture || {}),
    github: normalizeGithub(raw.github),
    workspace: normalizeWorkspace(raw.workspace),
    techConstraints: str(raw.techConstraints),
    team: {
      members: arr(raw.team && raw.team.members).map((m) => ({
        githubId: Number(m.githubId) || 0,
        login: str(m.login || m.githubLogin),
        name: str(m.name),
        role: str(m.role),
        modules: arr(m.modules).map(str).filter(Boolean),
        editModules: arr(m.editModules).map(str).filter(Boolean),
        editTasks: arr(m.editTasks).map(str).filter(Boolean),
        teamReviewedAt: m.teamReviewedAt || null,
      })).filter((m) => m.name),
      description: str(raw.team && raw.team.description),
      reviewer: str(raw.team && raw.team.reviewer),
      owner: str(raw.team && raw.team.owner),
      ownerLogin: str(raw.team && raw.team.ownerLogin),
      updatedAt: (raw.team && raw.team.updatedAt) || null,
      githubSyncedAt: (raw.team && raw.team.githubSyncedAt) || null,
    },
    scenarios: arr(raw.scenarios).map((s, i) => ({
      id: str(s.id) || 'SC' + (i + 1),
      title: str(s.title),
      description: str(s.description),
      module: str(s.module),
      priority: s.priority === 'P0' ? 'P0' : 'P1',
    })).filter((s) => s.title),
    scenarioDraft: raw.scenarioDraft && Array.isArray(raw.scenarioDraft.scenarios) ? {
      at: raw.scenarioDraft.at || nowIso(),
      instruction: str(raw.scenarioDraft.instruction),
      scenarios: arr(raw.scenarioDraft.scenarios).map((s, i) => ({
        id: str(s.id) || 'SC' + (i + 1),
        title: str(s.title),
        description: str(s.description),
        module: str(s.module),
        priority: s.priority === 'P0' ? 'P0' : 'P1',
      })).filter((s) => s.title),
    } : null,
    taskPlanDraft: raw.taskPlanDraft && Array.isArray(raw.taskPlanDraft.tasks) ? {
      at: raw.taskPlanDraft.at || nowIso(),
      instruction: str(raw.taskPlanDraft.instruction),
      tasks: arr(raw.taskPlanDraft.tasks),
    } : null,
    scaffold: raw.scaffold && ['pr_open', 'merged','closed'].includes(raw.scaffold.status) ? {
      status: raw.scaffold.status,
      ...(raw.scaffold.mergedAt?{mergedAt:str(raw.scaffold.mergedAt)}:{}),
      at: raw.scaffold.at || nowIso(),
      branch: str(raw.scaffold.branch) || 'main',
      pr: Number(raw.scaffold.pr) || 0,
      prUrl: str(raw.scaffold.prUrl),
      commit: str(raw.scaffold.commit),
      commitUrl: str(raw.scaffold.commitUrl),
      files: Number(raw.scaffold.files) || 0,
      testCommand: str(raw.scaffold.testCommand),
      notes: str(raw.scaffold.notes),
      fileMap: arr(raw.scaffold.fileMap).map((f) => ({ path: str(f && f.path), content: str(f && f.content) })).filter((f) => f.path),
      localFiles: Number(raw.scaffold.localFiles) || 0,
      localNote: str(raw.scaffold.localNote),
    } : null,
    reviews: arr(raw.reviews).slice(0, 20).map((r) => ({
      id: str(r.id) || 'rv_' + Math.random().toString(36).slice(2, 8),
      at: r.at || nowIso(),
      branch: str(r.branch),
      base: str(r.base),
      verdict: r.verdict === 'pass' ? 'pass' : 'needs_work',
      summary: str(r.summary),
      findings: arr(r.findings),
      stats: r.stats || null,
      commit: str(r.commit) || null,
      baseCommit: str(r.baseCommit) || null,
      ...(r.baselineBound?{baselineBound:true,designRevs:r.designRevs||null}:{}),
      ...(/^[a-f0-9]{64}$/.test(r.scopeHash||'')?{scopeHash:r.scopeHash}:{}),
      pr: Number(r.pr) || 0,
      prUrl: str(r.prUrl),
      status: ['ai_review', 'human_review', 'approved', 'merged'].includes(r.status) ? r.status : 'ai_review',
      human: r.human && typeof r.human === 'object' ? r.human : null,
      mergedAt: r.mergedAt || null,
      mergeCommit: str(r.mergeCommit) || null,
    })),
    progress: {
      decisions: arr(raw.progress?.decisions).map((d) => ({ at: d.at || nowIso(), text: str(d.text) })).filter((d) => d.text),
      advice: raw.progress?.advice || null,
    },
  };
  return doc;
}

function normalizeSummary(raw) {
  return {
    users: str(raw.users),
    goal: str(raw.goal),
    inScope: arr(raw.inScope).map(str).filter(Boolean),
    outOfScope: arr(raw.outOfScope).map(str).filter(Boolean),
    constraints: arr(raw.constraints).map(str).filter(Boolean),
    success: arr(raw.success).map(str).filter(Boolean),
  };
}

function normalizeFramework(raw) {
  const modules = arr(raw.modules).map((m, i) => ({
    id: str(m.id) || 'M' + (i + 1),
    name: str(m.name) || '未命名模块',
    responsibility: str(m.responsibility),
    outOfScope: arr(m.outOfScope).map(str).filter(Boolean),
    aiRole: str(m.aiRole),
    reviewChecklist: arr(m.reviewChecklist).map(str).filter(Boolean),
  }));
  const moduleIds = new Set(modules.map((m) => m.id));
  const tech = arr(raw.tech).map((t) => ({ name: str(t.name) || '未命名技术', why: str(t.why) }));
  const interfaces = arr(raw.interfaces).map((it, i) => ({
    id: str(it.id) || 'I' + (i + 1),
    module: moduleIds.has(str(it.module)) ? str(it.module) : (modules[0]?.id || ''),
    name: str(it.name) || '未命名接口',
    method: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].includes(str(it.method).toUpperCase()) ? str(it.method).toUpperCase() : 'GET',
    path: str(it.path).startsWith('/') ? str(it.path) : '/' + str(it.path),
    request: str(it.request),
    response: str(it.response),
    version: str(it.version) || '1.0.0',
    auth: str(it.auth),
    errors: arr(it.errors).map(str).filter(Boolean),
    idempotent: Boolean(it.idempotent),
  }));
  const taskStates = ['todo', 'doing', 'blocked', 'done'];
  const tasks = arr(raw.tasks).map((t, i) => ({
    id: str(t.id) || 'T' + (i + 1),
    module: moduleIds.has(str(t.module)) ? str(t.module) : (modules[0]?.id || ''),
    ...planningFields(t),
    createdAt:str(t.createdAt), startedAt:str(t.startedAt), completedAt:str(t.completedAt),
    title: str(t.title) || '未命名任务',
    estimate: [1, 2, 3, 5, 8].includes(Number(t.estimate)) ? Number(t.estimate) : 3,
    status: taskStates.includes(str(t.status)) ? str(t.status) : 'todo',
    blocker: str(t.blocker),
    priority: ['P0','P1','P2'].includes(t.priority) ? t.priority : 'P1',
    acceptance: arr(t.acceptance).map(str).filter(Boolean).slice(0,12).map(line => line.slice(0,300)),
    note: str(t.note),
    issue: Number(t.issue) || 0,
    assignee: str(t.assignee),
    branch: str(t.branch),
    ...(t.pull&&Number.isSafeInteger(t.pull.number)&&t.pull.number>0?{pull:{
      repo:str(t.pull.repo),number:t.pull.number,branch:str(t.pull.branch),base:str(t.pull.base),
      sha:str(t.pull.sha).slice(0,40),state:['open','closed','merged'].includes(t.pull.state)?t.pull.state:'open',
      mergeCommit:str(t.pull.mergeCommit).slice(0,40),
      ...(t.pull.baselineRevs&&['requirements','framework','interfaces','architecture'].every(k=>Number.isSafeInteger(t.pull.baselineRevs[k])&&t.pull.baselineRevs[k]>0)?
        {baselineRevs:Object.fromEntries(['requirements','framework','interfaces','architecture'].map(k=>[k,t.pull.baselineRevs[k]]))}:{}),
    }}:{}),
    aiRun: t.aiRun && typeof t.aiRun === 'object' ? {
      ...(t.aiRun.repo?{repo:str(t.aiRun.repo)}:{}),
      at: t.aiRun.at || null,
      status: ['pr_open', 'approved', 'merged', 'closed'].includes(str(t.aiRun.status)) ? str(t.aiRun.status) : 'pr_open',
      branch: str(t.aiRun.branch),
      base: str(t.aiRun.base),
      pr: Number(t.aiRun.pr) || 0,
      prUrl: str(t.aiRun.prUrl),
      commit: str(t.aiRun.commit).slice(0, 12),
      summary: str(t.aiRun.summary).slice(0, 1000),
      notes: str(t.aiRun.notes).slice(0, 1800),
      testCommand: str(t.aiRun.testCommand).slice(0, 300),
    } : null,
  }));
  return {
    modules,
    tech,
    interfaces,
    tasks,
    status: raw.status === 'confirmed' ? 'confirmed' : (modules.length || tech.length || interfaces.length || tasks.length ? 'draft' : 'empty'),
  };
}

function normalizeArchitecture(raw) {
  const layers = arr(raw.layers).map((l) => ({
    name: str(l.name) || '未命名分层',
    responsibility: str(l.responsibility),
    folders: arr(l.folders).map(str).filter(Boolean),
  }));
  const folders = arr(raw.folders).map((f) => ({
    path: str(f.path).replace(/^\/+/, ''),
    purpose: str(f.purpose),
  })).filter((f) => f.path);
  const decisions = arr(raw.decisions).map((d) => ({
    question: str(d.question),
    choice: str(d.choice),
    why: str(d.why),
  })).filter((d) => d.question && d.choice);
  const hasContent = layers.length || folders.length || decisions.length;
  return {
    layers,
    folders,
    decisions,
    status: raw.status === 'confirmed' ? 'confirmed' : (hasContent ? 'draft' : 'empty'),
  };
}

function normalizeGithub(raw) {
  if (!raw || typeof raw !== 'object') return null;
  const owner = str(raw.owner);
  const repo = str(raw.repo);
  if (!owner || !repo) return null;
  return {
    owner,
    repo,
    fullName: owner + '/' + repo,
    url: str(raw.url) || 'https://github.com/' + owner + '/' + repo,
    private: raw.private !== false,
    defaultBranch: str(raw.defaultBranch) || 'main',
    createdAt: raw.createdAt || nowIso(),
    syncedAt: raw.syncedAt || null,
    lastAttemptAt: raw.lastAttemptAt || null,
    syncError: str(raw.syncError) || null,
    repoMissing: Boolean(raw.repoMissing),
    missingSince: raw.missingSince || null,
    webhookId: Number(raw.webhookId) || 0,
    webhookUrl: str(raw.webhookUrl) || null,
    webhookError: str(raw.webhookError) || null,
    branches: arr(raw.branches).slice(0, 20).map((b) => ({
      name: str(b.name),
      sha: str(b.sha).slice(0, 7),
      message: str(b.message).split('\n')[0],
      author: str(b.author),
      date: str(b.date),
      url: str(b.url),
    })).filter((b) => b.name),
    commits: arr(raw.commits).slice(0, 10).map((c) => ({
      sha: str(c.sha).slice(0, 7),
      message: str(c.message).split('\n')[0],
      author: str(c.author),
      date: str(c.date),
      url: str(c.url),
    })),
    pulls: arr(raw.pulls).slice(0, 10).map((p) => ({
      number: Number(p.number) || 0,
      title: str(p.title),
      state: str(p.state) || 'open',
      url: str(p.url),
      user: str(p.user),
      head: str(p.head),
      headSha: str(p.headSha),
      baseSha: str(p.baseSha),
      base: str(p.base),
    })),
  };
}

function normalizeWorkspace(raw) {
  const workspace = raw && typeof raw === 'object' ? raw : {};
  const statuses = ['not_initialized', 'synced', 'local_changes', 'diverged', 'ahead', 'behind', 'error'];
  return {
    enabled: Boolean(workspace.enabled),
    status: statuses.includes(workspace.status) ? workspace.status : 'not_initialized',
    branch: str(workspace.branch),
    dirty: Boolean(workspace.dirty),
    ahead: Math.max(0, Number(workspace.ahead) || 0),
    behind: Math.max(0, Number(workspace.behind) || 0),
    localSha: str(workspace.localSha).slice(0, 40),
    remoteSha: str(workspace.remoteSha).slice(0, 40),
    syncedAt: workspace.syncedAt || null,
    message: str(workspace.message).slice(0, 500),
  };
}

function projectStats(doc) {
  const tasks = doc.framework.tasks || [];
  return {
    modules: doc.framework.modules.length,
    tasks: tasks.length,
    doing: tasks.filter((task) => task.status === 'doing').length,
    blocked: tasks.filter((task) => task.status === 'blocked').length,
    done: tasks.filter((task) => task.status === 'done').length,
  };
}

export function projectPayload(doc) {
  return {
    baselineChanges:baselineChanges(doc,doc.baseline?.revs),
    taskBaselines:Object.fromEntries(doc.framework.tasks.filter(t=>t.pull).map(t=>[t.id,pullBaseline(doc,t)])),
    board:clone(doc.board||{activity:[],read:{}}),
    checks:clone(doc.checks||[]),
    baseline:clone(doc.baseline||null),
    policy:clone(doc.policy||{mode:'auto',baselineApproval:'confirm'}),
    dialogue: clone(doc.dialogue || []),
    agentRuns: clone((doc.agentRuns || []).map(run => run.status === 'running' && Date.parse(run.startedAt) < bootTime
      ? { ...run, status: 'interrupted' } : run)),
    reviewAudit: clone(doc.reviewAudit || []),
    delivery: clone(doc.delivery || null),
    project: clone(doc.project),
    clarify: clone(doc.clarify),
    framework: clone(doc.framework),
    architecture: clone(doc.architecture),
    github: clone(doc.github),
    workspace: clone(doc.workspace),
    techConstraints: doc.techConstraints,
    team: clone(doc.team),
    scenarios: clone(doc.scenarios),
    scenarioDraft: clone(doc.scenarioDraft),
    taskPlanDraft: clone(doc.taskPlanDraft),
    scaffold: (() => {
      const s = clone(doc.scaffold);
      if (s) delete s.fileMap;
      return s;
    })(),
    reviews: clone(doc.reviews.map(review=>({...review,freshness:reviewFreshness(doc,review)}))),
    progress: clone(doc.progress),
    stats: projectStats(doc),
  };
}

function pathFor(id) {
  if (typeof id !== 'string' || !SAFE_ID.test(id)) throw v2Error(400, '非法项目 ID：' + id);
  return join(V2_DIR, id + '.json');
}

export async function readProject(id) {
  try {
    const doc=normalizeDoc(JSON.parse(await readFile(pathFor(id), 'utf8')));
    Object.defineProperty(doc,'baseUpdatedAt',{value:doc.project.updatedAt,writable:true,configurable:true,enumerable:false});
    return doc;
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

const projectWrites = new Map();

async function withProjectWrite(id, write) {
  const previous = projectWrites.get(id);
  const pending = previous ? previous.catch(() => {}).then(write) : Promise.resolve().then(write);
  projectWrites.set(id, pending);
  try {
    return await pending;
  } finally {
    if (projectWrites.get(id) === pending) projectWrites.delete(id);
  }
}

async function writeProject(doc, previous = null) {
  await mkdir(V2_DIR, { recursive: true });
  const next = normalizeDoc(doc);
  // New projects use the current schema. Existing documents remain readable
  // while the standalone migration prepares their historical timeline.
  next.schemaVersion = 2;
  next.rev = (Number(previous?.rev)||0)+1;
  const actor=deliveryContext.getStore()?.actor?.login || '本地用户';
  trackBoard(next,previous,actor,nowIso());
  recordDelivery(next, previous, doc.confirmation || {});
  delete next.confirmation;
  delete next.baseUpdatedAt;
  if(previous) {
    await backup(AGENT_DIR,previous);
    if(previous.delivery?.rev!==next.delivery.rev) await snapshot(AGENT_DIR,previous);
  }
  next.project.updatedAt = new Date(Math.max(Date.now(),(Date.parse(previous?.project.updatedAt)||0)+1)).toISOString();
  const path = pathFor(next.project.id);
  const tmp = path + '.tmp-' + process.pid + '-' + randomBytes(6).toString('hex');
  try {
    await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', {mode:0o600});
    await rename(tmp, path);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
  Object.defineProperty(next,'baseUpdatedAt',{value:next.project.updatedAt,writable:true,configurable:true,enumerable:false});
  return next;
}

export function saveProject(doc) {
  return withProjectWrite(doc?.project?.id, async () => {
    if (!doc?.project?.id) return writeProject(doc);
    const latest = await readProject(doc.project.id);
    if (latest) {
      const baseUpdatedAt = doc.baseUpdatedAt;
      if (baseUpdatedAt && latest.project.updatedAt && baseUpdatedAt !== latest.project.updatedAt) {
        throw v2Error(409, '项目内容已被其他操作更新，请刷新后重试', { code: 'PROJECT_WRITE_CONFLICT', expected: baseUpdatedAt, actual: latest.project.updatedAt });
      }
      // 团队身份和授权只走 updateProject，旧快照保存不能覆盖它们。
      for(const key of ['board','checks','policy','baseline','artifactVersions','usage']) if(latest[key]) doc[key]=latest[key];
      doc.team = latest.team;
      if (latest.dialogue) doc.dialogue = latest.dialogue;
      if (latest.agentRuns) doc.agentRuns = latest.agentRuns;
      if (latest.reviewAudit) doc.reviewAudit = latest.reviewAudit;
      retainModuleGrants({ framework: latest.framework, team: doc.team }, doc.framework.modules);
    }
    const saved=await writeProject(doc, latest);
    Object.defineProperty(doc,'baseUpdatedAt',{value:saved.project.updatedAt,writable:true,configurable:true,enumerable:false});
    return saved;
  });
}

export function updateProject(id, update) {
  return withProjectWrite(id, async () => {
    const doc = await readProject(id);
    if (!doc) throw v2Error(404, '项目不存在：' + id);
    const previous = clone(doc);
    if (await update(doc) === false) return doc;
    return writeProject(doc, previous);
  });
}

export async function deleteProject(id) {
  return withProjectWrite(id,async()=>{
    try {
      await unlink(pathFor(id));
      return true;
    } catch (err) {
      if (err.code === 'ENOENT') return false;
      throw err;
    }
  });
}

export async function archiveProject(id, archived = true) {
  return updateProject(id, (doc) => {
    if (doc.project.archived === Boolean(archived)) return false;
    doc.project.archived = Boolean(archived);
    doc.project.archivedAt = archived ? nowIso() : null;
  });
}

export async function archiveIdea(id, archived = true) {
  const doc = await readIdea(id);
  if (!doc) throw v2Error(404, '想法不存在：' + id);
  doc.archived = Boolean(archived);
  doc.archivedAt = archived ? nowIso() : null;
  doc.updatedAt = nowIso();
  return saveIdea(doc);
}

export async function listGithubProjectDocs() {
  let names = [];
  try {
    names = (await readdir(V2_DIR)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    try {
      const doc = normalizeDoc(JSON.parse(await readFile(join(V2_DIR, name), 'utf8')));
      if (doc.github) out.push(doc);
    } catch {
      /* 跳过坏文件 */
    }
  }
  return out;
}

export async function findProjectByGithub(fullName) {
  const target = str(fullName).toLowerCase();
  if (!target) return null;
  let names = [];
  try {
    names = (await readdir(V2_DIR)).filter((n) => n.endsWith('.json'));
  } catch {
    return null;
  }
  for (const name of names) {
    try {
      const doc = normalizeDoc(JSON.parse(await readFile(join(V2_DIR, name), 'utf8')));
      if (doc.github && String(doc.github.fullName).toLowerCase() === target) return doc;
    } catch {
      /* ignore */
    }
  }
  return null;
}

export async function createProjectFromGithub(meta) {
  const fullName = str(meta.fullName);
  if (!fullName.includes('/')) throw v2Error(400, '仓库格式应为 owner/repo');
  const [owner, repo] = fullName.split('/');
  const description = str(meta.description);
  const idea = description && description.length >= 6 ? description : 'GitHub 仓库 ' + fullName;
  const doc = await createProject({
    idea,
    name: fullName,
    origin: { kind: 'github', repo: fullName },
    step: 'progress',
  });
  const collaborators = arr(meta.collaborators).map((member) => ({
    githubId: Number(member.githubId) || 0,
    login: str(member.login),
    name: str(member.name) || str(member.login),
    role: '',
    modules: [],
    editModules: [],
    editTasks: [],
  })).filter((member) => member.login);
  const teamOwner = owner;
  if (!collaborators.some((member) => member.login.toLowerCase() === teamOwner.toLowerCase())) {
    collaborators.unshift({ githubId: 0, login: teamOwner, name: teamOwner, role: '', modules: [], editModules: [], editTasks: [] });
  }
  doc.team = {
    members: collaborators, description: '', reviewer: '', owner: teamOwner, ownerLogin: teamOwner,
    updatedAt: nowIso(), githubSyncedAt: Array.isArray(meta.collaborators) ? nowIso() : null,
  };
  doc.clarify.summary = { users: '', goal: description, inScope: [], outOfScope: [], constraints: [], success: [] };
  doc.clarify.status = 'confirmed';
  const languages = meta.languages && typeof meta.languages === 'object' ? meta.languages : {};
  doc.framework.tech = Object.entries(languages)
    .sort((a, b) => Number(b[1]) - Number(a[1]))
    .slice(0, 4)
    .map(([name]) => ({ name, why: 'GitHub 语言统计' }));
  doc.framework.status = doc.framework.tech.length ? 'draft' : 'empty';
  doc.architecture.folders = (meta.folders || []).slice(0, 12).map((path) => ({ path, purpose: '' }));
  doc.architecture.status = doc.architecture.folders.length ? 'draft' : 'empty';
  doc.github = normalizeGithub({
    owner,
    repo,
    url: meta.url,
    private: meta.private,
    defaultBranch: meta.defaultBranch,
    createdAt: meta.createdAt,
    description,
    commits: meta.commits || [],
    pulls: meta.pulls || [],
    syncedAt: meta.syncedAt || nowIso(),
  });
  return updateProject(doc.project.id, (current) => Object.assign(current, doc));
}

export async function createProject({ idea, name, origin, summary, step, localPath, actor }) {
  const text = str(idea);
  if (text.length < 6) throw v2Error(400, '请用一句话说清想法（至少 6 个字）');
  const doc = emptyProjectDoc({ idea: text, name });
  if (actor) {
    doc.team = { owner: actor.name || actor.login, ownerLogin: actor.login,
      members: [{ githubId: actor.id, login: actor.login, name: actor.name || actor.login }] };
  }
  doc.project.localPath = str(localPath);
  if (origin && ['idea', 'github'].includes(origin.kind)) {
    doc.project.origin = {
      kind: origin.kind,
      ideaId: str(origin.ideaId) || undefined,
      repo: str(origin.repo) || undefined,
    };
  }
  if (summary) {
    doc.clarify.summary = normalizeSummary(summary);
    doc.clarify.status = 'confirmed';
  }
  if (step && STEPS.includes(step)) doc.project.step = step;
  return saveProject(doc);
}

export async function createProjectFromIdea(ideaDoc, localPath = '', actor) {
  const analysis = ideaDoc.analysis || {};
  const summary = {
    users: str(analysis.targetUsers),
    goal: str(analysis.summary),
    inScope: arr(analysis.suggestedScope),
    outOfScope: arr(analysis.notNow),
    constraints: [],
    success: arr(analysis.successSignals),
  };
  const doc = await createProject({
    idea: ideaDoc.idea,
    name: ideaDoc.name,
    origin: { kind: 'idea', ideaId: ideaDoc.id },
    summary,
    step: 'framework',
    localPath,
    actor,
  });
  return doc;
}

export async function saveArchitecture(doc, architecture) {
  doc.architecture = normalizeArchitecture(architecture);
  return saveProject(doc);
}

export async function saveGithub(doc, github) {
  doc.github = normalizeGithub(github);
  return saveProject(doc);
}

export async function listProjectDocuments({ includeArchived = false, actor = null, includeUnassigned = false } = {}) {
  let names = [];
  try {
    names = (await readdir(V2_DIR)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    try {
      const doc = normalizeDoc(JSON.parse(await readFile(join(V2_DIR, name), 'utf8')));
      if (doc.project.archived && !includeArchived) continue;
      if (actor) {
        const owner = projectOwnerLogin(doc);
        if (!isProjectOwner(doc, actor) && !projectMember(doc, actor) && !(includeUnassigned && !owner)) continue;
      }
      out.push(doc);
    } catch {
      /* 跳过坏文件 */
    }
  }
  out.sort((a, b) => String(b.project.updatedAt).localeCompare(String(a.project.updatedAt)));
  return out;
}

export async function listProjects(options = {}) {
  const {actor,includeUnassigned}=options;
  return (await listProjectDocuments(options)).map(doc => ({
    id: doc.project.id,
    name: doc.project.name,
    idea: doc.project.idea,
    step: doc.project.step,
    archived: doc.project.archived,
    canArchive: !actor || isProjectOwner(doc, actor) || Boolean(includeUnassigned&&!projectOwnerLogin(doc)),
    updatedAt: doc.project.updatedAt,
    stats: projectStats(doc),
    github: doc.github ? {
      fullName: doc.github.fullName,
      syncedAt: doc.github.syncedAt,
      syncError: doc.github.syncError,
      webhookId: doc.github.webhookId,
      lastCommit: doc.github.commits[0] || null,
      branchCount: (doc.github.branches || []).length,
      latestBranch: (doc.github.branches || [])[0] || null,
    } : null,
  }));
}

export function projectOwnerLogin(doc) {
  return (doc.team.ownerLogin || doc.github?.owner || '').toLowerCase();
}

export function isProjectOwner(doc, actor) {
  const owner = projectOwnerLogin(doc);
  if(actor.provider==='portal')return owner===actor.login.toLowerCase();
  const member = doc.team.members.find((item) => item.login.toLowerCase() === owner);
  return member?.githubId ? member.githubId === actor.id : owner === actor.login.toLowerCase();
}

export function retainModuleGrants(doc, nextModules) {
  const unchanged = new Set(doc.framework.modules.filter((previous) =>
    nextModules.some((module) => module.id === previous.id && module.name === previous.name)).map((module) => module.id));
  for (const member of doc.team.members) {
    member.modules = member.modules.filter((id) => unchanged.has(id));
    member.editModules = member.editModules.filter((id) => unchanged.has(id));
    member.editTasks = member.editTasks.filter((id) => unchanged.has(id));
  }
}

export function projectMember(doc, actor) {
  if(actor.provider==='portal')return doc.team.members.find(member=>member.login&&member.login.toLowerCase()===actor.login.toLowerCase());
  return doc.team.members.find((member) => member.githubId
    ? member.githubId === actor.id
    : member.login && member.login.toLowerCase() === actor.login.toLowerCase());
}

export async function saveClarify(doc, patch) {
  if (!patch || typeof patch !== 'object') throw v2Error(400, '澄清数据格式错误');
  if (Array.isArray(patch.questions)) {
    doc.clarify.questions = arr(patch.questions).map((q, i) => ({
      id: str(q.id) || 'Q' + (i + 1),
      q: str(q.q),
      why: str(q.why),
      options: arr(q.options).map(str).filter(Boolean),
      answer: str(q.answer),
    })).filter((q) => q.q);
  }
  if (patch.summary) doc.clarify.summary = normalizeSummary(patch.summary);
  if (patch.status) doc.clarify.status = patch.status;
  if (patch.round) doc.clarify.round = Number(patch.round) || doc.clarify.round;
  return saveProject(doc);
}

export async function saveAnswers(doc, answers) {
  const list = arr(answers).map((a) => ({ id: str(a.id), answer: str(a.answer) }));
  const byId = new Map(list.map((a) => [a.id, a.answer]));
  for (const q of doc.clarify.questions) {
    if (byId.has(q.id)) q.answer = byId.get(q.id);
  }
  const answered = doc.clarify.questions.filter((q) => q.answer);
  for (const q of answered) {
    if (!doc.clarify.qa.some((x) => x.q === q.q)) doc.clarify.qa.push({ q: q.q, a: q.answer });
  }
  doc.clarify.status = 'asking';
  return saveProject(doc);
}

export async function saveFramework(doc, framework) {
  const next = await updateProject(doc.project.id, (current) => {
    const normalized = normalizeFramework(framework);
    const old=new Map(current.framework.tasks.map(t=>[t.id,t]));
    const tasks=normalized.tasks.map(t=>{
      const previous=old.get(t.id);
      return previous?{...previous,title:t.title,module:t.module,estimate:t.estimate}:{...t,pull:undefined,aiRun:null,issue:0};
    });
    const ids=new Set(tasks.map(t=>t.id));
    tasks.push(...current.framework.tasks.filter(t=>!ids.has(t.id)));
    if(tasks.some(t=>!normalized.modules.some(m=>m.id===t.module)))throw v2Error(409,'请先迁移关联工作项，再移除模块');
    validateGraph(tasks);
    normalized.tasks=tasks;
    retainModuleGrants(current, normalized.modules);
    current.framework = normalized;
  });
  doc.framework = next.framework;
  return next;
}

export async function saveTasks(doc, tasks) {
  const next = await updateProject(doc.project.id, (current) => {
    const old=new Map(current.framework.tasks.map(t=>[t.id,t]));
    const rows=tasks.map((row,i)=>{
      const id=str(row.id)||'T'+(i+1),previous=old.get(id);
      return {...previous,...row,id,pull:previous?.pull,aiRun:previous?.aiRun||row.aiRun};
    });
    const ids=new Set(rows.map(row=>row.id));
    for(const task of old.values())if(!ids.has(task.id))rows.push(task);
    validateGraph(rows);
    current.framework=normalizeFramework({...current.framework,tasks:rows});
  });
  doc.framework = next.framework;
  return next;
}

export async function applyProjectChange(doc, change) {
  if (!change || typeof change !== 'object') throw v2Error(400, '项目变更草案格式错误');
  const impacted = new Set(arr(change.impactedStages));
  const next = await updateProject(doc.project.id, (current) => {
    if (impacted.has('clarify')) {
      current.clarify.summary = normalizeSummary(change.summary);
      current.clarify.status = 'ready';
    }
    if (impacted.has('framework')) {
      const proposed = normalizeFramework(change.framework);
      const previousModules = new Map(current.framework.modules.map((module) => [module.id, module]));
      const previousTasks = new Map(current.framework.tasks.map((task) => [task.id, task]));
      proposed.modules = proposed.modules.map((module) => {
        const previous = previousModules.get(module.id);
        return previous && previous.name === module.name
          ? { ...module, aiRole: previous.aiRole, reviewChecklist: previous.reviewChecklist }
          : module;
      });
      proposed.tasks = proposed.tasks.map((task) => {
        const previous = previousTasks.get(task.id);
        return previous ? { ...previous, module:task.module,title:task.title,estimate:task.estimate } : task;
      });
      const existing=new Set(proposed.tasks.map(task=>task.id));
      proposed.tasks.push(...current.framework.tasks.filter(task=>!existing.has(task.id)));
      if(proposed.tasks.some(t=>!proposed.modules.some(m=>m.id===t.module)))throw v2Error(409,'请先迁移关联工作项，再移除模块');
      validateGraph(proposed.tasks);
      retainModuleGrants(current, proposed.modules);
      current.framework = proposed;
      current.framework.status = 'draft';
    }
    if (impacted.has('architecture')) {
      current.architecture = normalizeArchitecture(change.architecture);
      current.architecture.status = 'draft';
    }
    if (impacted.has('progress')) {
      current.progress.decisions.unshift({ at: nowIso(), text: '智能体变更已应用，需重新检查受影响任务与进度' });
    }
    const order = ['clarify', 'framework', 'architecture', 'progress'];
    current.project.step = order.find((step) => impacted.has(step)) || current.project.step;
  });
  doc.project = next.project;
  doc.clarify = next.clarify;
  doc.framework = next.framework;
  doc.architecture = next.architecture;
  doc.progress = next.progress;
  return next;
}

export async function setStep(doc, step) {
  if (!STEPS.includes(step)) throw v2Error(400, '未知步骤：' + step);
  doc.project.step = step;
  return saveProject(doc);
}


// ────────────── 想法验证区（idea） ──────────────
const IDEA_SAFE = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

function normalizeIdea(raw) {
  if (!raw || typeof raw !== 'object' || !raw.id) throw v2Error(422, '想法数据不完整');
  return {
    id: raw.id,
    idea: str(raw.idea),
    name: str(raw.name) || str(raw.idea).slice(0, 14) || '未命名想法',
    status: ['draft', 'analyzed', 'transferred'].includes(raw.status) ? raw.status : 'draft',
    analysis: raw.analysis && typeof raw.analysis === 'object' ? raw.analysis : null,
    analysisStale: Boolean(raw.analysisStale),
    qa: arr(raw.qa).slice(0, 5).map((r, i) => ({
      round: Number(r && r.round) || i + 1,
      questions: arr(r && r.questions).map((q, j) => ({
        id: str(q && q.id) || 'q' + (j + 1),
        question: str(q && q.question),
        why: str(q && q.why),
      })).filter((q) => q.question),
      answers: arr(r && r.answers).map((a) => ({
        question: str(a && a.question),
        answer: str(a && a.answer),
      })).filter((a) => a.question),
    })),
    projectId: str(raw.projectId) || null,
    archived: Boolean(raw.archived),
    archivedAt: str(raw.archivedAt) || null,
    createdAt: raw.createdAt || nowIso(),
    updatedAt: raw.updatedAt || nowIso(),
  };
}

export function emptyIdeaDoc({ idea, name }) {
  const at = nowIso();
  const text = str(idea);
  return {
    id: 'i_' + randomBytes(4).toString('hex'),
    idea: text,
    name: str(name) || text.slice(0, 14) || '未命名想法',
    status: 'draft',
    analysis: null,
    analysisStale: false,
    qa: [],
    projectId: null,
    createdAt: at,
    updatedAt: at,
  };
}

function ideaPathFor(id) {
  if (typeof id !== 'string' || !IDEA_SAFE.test(id)) throw v2Error(400, '非法想法 ID：' + id);
  return join(IDEA_DIR, id + '.json');
}

export async function createIdea({ idea, name }) {
  const text = str(idea);
  if (text.length < 6) throw v2Error(400, '请用一句话说清想法（至少 6 个字）');
  return saveIdea(emptyIdeaDoc({ idea: text, name }));
}

export async function readIdea(id) {
  try {
    return normalizeIdea(JSON.parse(await readFile(ideaPathFor(id), 'utf8')));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

const ideaWrites = new Map();

async function withIdeaWrite(id, write) {
  const previous = ideaWrites.get(id);
  const pending = previous ? previous.catch(() => {}).then(write) : Promise.resolve().then(write);
  ideaWrites.set(id, pending);
  try { return await pending; }
  finally { if (ideaWrites.get(id) === pending) ideaWrites.delete(id); }
}

async function writeIdea(doc) {
  await mkdir(IDEA_DIR, { recursive: true });
  const next = normalizeIdea(doc);
  next.updatedAt = nowIso();
  const path = ideaPathFor(next.id);
  const tmp = path + '.tmp-' + process.pid + '-' + randomBytes(6).toString('hex');
  try {
    await writeFile(tmp, JSON.stringify(next, null, 2) + '\n', {mode:0o600});
    await rename(tmp, path);
  } catch (error) {
    await unlink(tmp).catch(() => {});
    throw error;
  }
  return next;
}

export async function saveIdea(doc) {
  return withIdeaWrite(doc?.id, () => writeIdea(doc));
}

async function mutateIdea(id, update) {
  return withIdeaWrite(id, async () => {
    const doc = await readIdea(id);
    if (!doc) throw v2Error(404, '想法不存在：' + id);
    const result = await update(doc);
    if (result === false) return doc;
    return writeIdea(doc);
  });
}

export async function listIdeas({ includeArchived = false } = {}) {
  let names = [];
  try {
    names = (await readdir(IDEA_DIR)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const out = [];
  for (const name of names) {
    try {
      const doc = normalizeIdea(JSON.parse(await readFile(join(IDEA_DIR, name), 'utf8')));
      if (doc.archived && !includeArchived) continue;
      out.push({
        id: doc.id,
        idea: doc.idea,
        name: doc.name,
        status: doc.status,
        archived: doc.archived,
        verdict: doc.analysis && doc.analysis.verdict ? doc.analysis.verdict : null,
        analysisStale: doc.analysisStale,
        projectId: doc.projectId,
        updatedAt: doc.updatedAt,
      });
    } catch {
      /* 跳过坏文件 */
    }
  }
  out.sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
  return out;
}

export async function updateIdea(id, { idea, name }) {
  return mutateIdea(id, (doc) => {
    if (idea != null) {
      const text = str(idea);
      if (text.length < 6) throw v2Error(400, '想法至少 6 个字');
      doc.idea = text;
    }
    if (name != null) doc.name = str(name) || doc.idea.slice(0, 14);
    if (doc.analysis) doc.analysisStale = true;
  });
}

export async function saveIdeaQuestions(id, round, questions) {
  return mutateIdea(id, (doc) => {
    const n = Number(round) || (doc.qa.length + 1);
    const list = arr(questions).map((q, i) => ({ id: str(q && q.id) || 'q' + (i + 1), question: str(q && q.question), why: str(q && q.why) })).filter((q) => q.question);
    const idx = doc.qa.findIndex((r) => r.round === n);
    if (idx >= 0) doc.qa[idx].questions = list;
    else doc.qa.push({ round: n, questions: list, answers: [] });
    doc.qa.sort((a, b) => a.round - b.round);
    doc.qa = doc.qa.slice(0, 5);
    doc.analysisStale = Boolean(doc.analysis);
  });
}

export async function saveIdeaAnswers(id, round, answers) {
  return mutateIdea(id, (doc) => {
    const n = Number(round) || (doc.qa.length || 1);
    const list = arr(answers).map((a) => ({ question: str(a && a.question), answer: str(a && a.answer) })).filter((a) => a.question);
    const idx = doc.qa.findIndex((r) => r.round === n);
    if (idx >= 0) doc.qa[idx].answers = list;
    else doc.qa.push({ round: n, questions: [], answers: list });
    doc.qa.sort((a, b) => a.round - b.round);
    doc.analysisStale = Boolean(doc.analysis);
  });
}

export async function saveIdeaAnalysis(id, analysis) {
  return mutateIdea(id, (doc) => {
    doc.analysis = analysis;
    doc.analysisStale = false;
    doc.status = 'analyzed';
  });
}

export async function markIdeaTransferred(id, projectId) {
  return mutateIdea(id, (doc) => {
    doc.status = 'transferred';
    doc.projectId = projectId;
  });
}

export async function unlinkDeletedIdeaProject(id, projectId) {
  if (!id) return false;
  return mutateIdea(id, (doc) => {
    if (doc.projectId !== projectId) return false;
    doc.status = doc.analysis ? 'analyzed' : 'draft';
    doc.projectId = null;
  }).then((result) => result.projectId == null);
}
