#!/usr/bin/env node
import './env.mjs';
// 本地控制台服务：零依赖，只监听回环地址。
// MLserver 网关按 Host 转发，协作模式下由 Weft 验证 GitHub 身份和项目权限。
// 数据出口只有一个：buildReport。网页看到的判据与 CLI 看到的必然是同一份。

import { createServer } from 'node:http';
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import {artifact,patchArtifact,restore} from './artifacts.mjs';
import {sameApprovalVersion} from './baseline.mjs';
import * as agent from './agent/engine.mjs';
import {createDeliveryJournal,jobRecord} from './delivery-jobs.mjs';
import {backupStatus,startBackupScheduler} from './backup-scheduler.mjs';
import {append as appendAgent,safeText} from './agent/storage.mjs';
import {getSnapshot,backup} from '../src/v2/history.mjs';
import {updateBoard} from '../src/v2/planning.mjs';
import {collaborationOverview,readMentionsThrough} from '../src/v2/collaboration.mjs';
import {searchKinds,searchWorkspace} from '../src/v2/search.mjs';
import {reviewContext} from '../src/v2/review-context.mjs';
import { meterFor, modelUsage, withModelScope, workspaceModelUsage } from './model-usage.mjs';
import { importIssues, previewIssueImport } from '../src/v2/issue-import.mjs';
import { modelMeter } from '../src/ai/meter.mjs';
import {appendReviewAudit as writeReviewAudit,matchesScaffoldPull,recordReviewedMerge,reviewedMergeMatches,setTaskPull,taskEvidence,taskHandoff} from '../src/v2/handoff.mjs';
import {pullBaseline,reviewBlock,reviewScope} from '../src/v2/delivery-review.mjs';
import {checkBranch,runSnapshot,validCheckCommand} from '../src/v2/checks.mjs';
import {projectChecks,writeCheckEvidence,checkLog,checkSummary} from '../src/v2/check-evidence.mjs';
import {applyCandidate,assertCandidatePath} from '../src/v2/candidate.mjs';
import {assessMergeEvidence} from '../src/v2/merge-evidence.mjs';
import {isSensitivePreviewPath} from '../src/v2/preview.mjs';
import { deliveryContext } from '../src/v2/delivery.mjs';
import { mkdir, readFile, readdir, realpath, stat } from 'node:fs/promises';
import { homedir } from 'node:os';
import { setTimeout as delay } from 'node:timers/promises';

import { fileURLToPath } from 'node:url';
import { dirname, extname, join, relative, resolve, sep } from 'node:path';
import { buildReport } from '../src/report.mjs';
import { makeProject } from '../src/spec/model.mjs';
import {findPullByBranch} from '../src/v2/github.mjs';
import { attributeCommits } from '../src/git/attribution.mjs';
import { traceEntity } from '../src/trace.mjs';
import { REVIEW_DIFF_LIMIT } from '../src/ai/v2-prompts.mjs';
import {
  clearOAuthCookies,
  exchangeGithubCode,
  githubAuthorizationUrl,
  githubOAuthConfigured,
  githubOAuthRequired,
  requestIdentity,
  hybridAuth,
  githubSessionCookie,
  oauthStateCookie,
  sessionStatus,
  verifyOAuthState,
} from '../src/v2/auth.mjs';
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
  AGENT_DIR,
  archiveIdea as archiveV2Idea,
  archiveProject as archiveV2Project,
  createIdea as createV2Idea,
  createProject as createV2Project,
  createProjectFromGithub as createV2ProjectFromGithub,
  createProjectFromIdea as createV2ProjectFromIdea,
  deleteProject as deleteV2Project,
  findProjectByGithub as findV2ProjectByGithub,
  listIdeas as listV2Ideas,
  listProjectDocuments,
  listProjects as listV2Projects,
  markIdeaTransferred as markV2IdeaTransferred,
  projectPayload as v2Payload,
  projectMember,
  projectOwnerLogin,
  isProjectOwner,
  retainModuleGrants,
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
  unlinkDeletedIdeaProject as unlinkV2IdeaProject,
  updateProject as updateV2Project,
  saveProject as saveV2Project,
  saveTasks as saveV2Tasks,
  applyProjectChange,
  setStep as setV2Step,
} from '../src/v2/store.mjs';
import {
  ensureProjectGithubFresh,
  ensureWebhookForDoc,
  githubSyncState,
  saveRepositoryRefresh,
  setMergeSyncListener,
  startAutoSync,
  syncAll as syncAllGithub,
  syncProjectByRepo,
  syncTaskPulls,
  syncProjectTeam,
  refreshProjectTeam,
} from '../src/v2/sync.mjs';
import { deleteWorkspace, initializeEmptyRepository, listWorkspaceFiles, readWorkspaceFile, readWorkspaceBranchContext, syncWorkspace } from '../src/v2/workspace.mjs';
import { getWorkspacePreview, proxyWorkspacePreview, startWorkspacePreview, stopWorkspacePreview } from '../src/v2/preview.mjs';
import {
  clearGithubToken,
  closePullRequest as closeGithubPullRequest,
  createIssue as createGithubIssue,
  createRepo as createGithubRepo,
  deleteRepo as deleteGithubRepo,
  commitFiles as commitGithubFiles,
  compareBranches as compareGithubBranches,
  createBranchRef as createGithubBranch,
  createPullRequest as createGithubPullRequest,
  getBranchSha as getGithubBranchSha,
  getPullRequest as getGithubPullRequest,
  getCommitChecks,
  getPullRequestFiles as getGithubPullRequestFiles,
  mergePullRequest as mergeGithubPullRequest,
  getReadme as getGithubReadme,
  getRepoExtras as getGithubRepoExtras,
  getRepoTree as getGithubRepoTree,
  scaffoldBase,
  scaffoldBaseHasCode,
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
const { version: VERSION } = JSON.parse(await readFile(join(APP, 'package.json'), 'utf8'));
const fsRoot = () => process.env.LOOM_FS_ROOT || homedir();

function isInsideRoot(target, root) {
  return target === root || target.startsWith(root + sep);
}

async function assertSafeDirectoryTarget(target, root) {
  const realRoot = await realpath(root).catch(() => '');
  if (!realRoot) throw httpError(400, '允许目录不存在');
  let existing = target;
  while (true) {
    const real = await realpath(existing).catch(() => '');
    if (real) {
      const resolvedTarget = resolve(real, relative(existing, target));
      if (!isInsideRoot(resolvedTarget, realRoot)) throw httpError(400, '只能创建 ' + root + ' 下的目录');
      return;
    }
    const parent = dirname(existing);
    if (parent === existing) break;
    existing = parent;
  }
  throw httpError(400, '无法校验目录路径');
}

function expandPath(value) {
  const raw = String(value || '').trim();
  if (!raw) return '';
  const expanded = raw === '~' ? homedir() : (raw.startsWith('~/') ? homedir() + raw.slice(1) : raw);
  return resolve(expanded);
}

async function resolveFsRoot() {
  const root = fsRoot();
  try {
    return await realpath(root);
  } catch {
    return root;
  }
}

async function writeScaffoldLocal(dir, files) {
  const root = await resolveFsRoot();
  const real = await realpath(dir);
  if (!isInsideRoot(real, root)) return { written: 0, note: '本地目录不在允许范围内，未写入' };
  const entries = await readdir(real);
  if (entries.length) return { written: 0, note: '本地目录非空，未写入' };
  await applyCandidate(real,files);
  return {written:files.length,note:''};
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
const exclusiveJobs=new Set();
const deliveryJournal=createDeliveryJournal(join(AGENT_DIR,'jobs'));

function startExclusiveJob(kind,key,task,delivery){
  if(exclusiveJobs.has(key))throw httpError(409,'已有操作正在处理，请等待完成');
  exclusiveJobs.add(key);
  return startJob(kind,task,delivery,()=>exclusiveJobs.delete(key));
}
const requestContext = deliveryContext;
const agentIdentity=Symbol('weft.agentIdentity');
const seenWebhookDeliveries = new Set();

function startJob(kind,task,delivery,onSettled) {
  const id = 'job_' + randomBytes(16).toString('hex');
  const actorId = requestContext.getStore()?.actor?.id;
  const job = { id, kind, actorId, project:delivery?.project,status: 'running', startedAt: Date.now(), finishedAt: null, result: null, error: null };
  jobs.set(id, job);
  for(const [key,value] of jobs)if(value.finishedAt&&Date.now()-value.finishedAt>JOB_TTL)jobs.delete(key);
  Promise.resolve().then(async()=>{
    let journal;
    try{
      if(delivery){
        journal=await deliveryJournal.start({...delivery,id,kind,actorId});
        job.stage='queued';
      }
      const result=await task(journal&&{async checkpoint(stage,fields){
        await journal.checkpoint(stage,fields);
        job.stage=stage;
      }});
      if(journal)await journal.finish('done');
      job.result=result;
      job.status='done';
    }catch(err){
      if(journal)await journal.finish('error').catch(()=>{});
      job.status='error';
      job.error={message:safeText(err?.message||err,600)};
    }finally{
      job.finishedAt = Date.now();
      onSettled?.();
    }
  });
  return job;
}

function readJob(id) {
  const job = jobs.get(id);
  if (!job || (githubOAuthRequired() && job.actorId !== requestContext.getStore()?.actor?.id)) {
    throw httpError(404, '任务不存在：' + id);
  }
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
    ...(job.stage?{stage:job.stage}:{}),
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

async function isWorkspaceAdmin(actor) {
  if (!githubOAuthRequired()) return true;
  if (!actor) return false;
  const login = process.env.LOOM_GITHUB_ADMIN_LOGIN || (await githubStatus()).login || '';
  return actor.login.toLowerCase() === login.toLowerCase();
}

async function isWorkspaceAdminConfigured() {
  if (String(process.env.LOOM_GITHUB_ADMIN_LOGIN || '').trim()) return true;
  return Boolean((await githubStatus()).login);
}

function projectAccess(doc, req) {
  const actor = req.actor;
  const owner = projectOwnerLogin(doc);
  const sameOwner = actor && isProjectOwner(doc, actor);
  if (!githubOAuthRequired() || sameOwner || (req.workspaceAdmin && !owner)) {
    const moduleIds = doc.framework.modules.map((module) => module.id);
    return { role: 'owner', id: actor?.id, login: actor?.login || '', canManageTeam: true, canReview: true,
      editModules: moduleIds, editTasks: moduleIds, teamReviewed: Boolean(actor && projectMember(doc, actor)?.teamReviewedAt) };
  }
  if (!actor) throw httpError(401, '请先使用 GitHub 账号登录 Weft');
  const login = actor.login.toLowerCase();
  const member = projectMember(doc, actor);
  if (!member) throw httpError(403, '你不是此项目的 GitHub 协作者');
  return {
    role: 'member',
    id: actor.id,
    login,
    canManageTeam: false,
    canReview: false,
    editModules: member.editModules,
    editTasks: member.editTasks,
    teamReviewed: Boolean(member.teamReviewedAt),
  };
}

async function requireProject(req, id, permission = 'view') {
  const doc = await requireV2Doc(id);
  const access = projectAccess(doc, req);
  if (permission === 'owner' && access.role !== 'owner') throw httpError(403, '只有项目负责人可以执行此操作');
  if (permission === 'editModules' && access.role !== 'owner' && !access.editModules.length) throw httpError(403, '负责人尚未授权你编辑模块');
  if (permission === 'editTasks' && access.role !== 'owner' && !access.editTasks.length) throw httpError(403, '负责人尚未授权你编辑任务');
  return { doc, access };
}

function previewRoute(path) {
  return path.match(/^(?:\/p|\/api\/v2\/project\/workspace\/preview)\/([a-z0-9][a-z0-9_-]{0,63})\/([a-z0-9_-]{40,50})(\/.*)?$/i);
}

function safeLogPath(path) {
  return String(path || '')
    .replace(/(\/p\/[a-z0-9][a-z0-9_-]{0,63}\/)[a-z0-9_-]{40,50}/ig, '$1[redacted]')
    .replace(/(\/api\/v2\/project\/workspace\/preview\/[a-z0-9][a-z0-9_-]{0,63}\/)[a-z0-9_-]{40,50}/ig, '$1[redacted]');
}

function cacheOpenPull(doc,pr,details){
  const index=doc.github.pulls.findIndex(row=>row.number===pr.number);
  if(pr.state!=='open'){
    if(index>=0)doc.github.pulls.splice(index,1);
    return;
  }
  if(index>=0)Object.assign(doc.github.pulls[index],details);
  else doc.github.pulls.unshift({number:pr.number,url:pr.url,state:pr.state,...details});
}
function appendReviewAudit(doc, req, review, action) {
  writeReviewAudit(doc,review,req.actor?.login||'本地用户',action);
}

function recordHumanReview(doc,req,review,approved,note,via) {
  review.human={approved,by:req.actor?.login||doc.team.owner||'负责人',at:new Date().toISOString(),note,...(via?{via}:{})};
  review.status=approved?'approved':'ai_review';
  appendReviewAudit(doc,req,review,approved?'approved':'rejected');
}

function unchangedHumanReview(review,approval) {
  const {humanAt}=approval.details.guard;
  return humanAt===undefined
    ? !review.human?.at||review.human.at<=approval.createdAt
    : (review.human?.at||null)===humanAt;
}

function assertCurrentReview(doc,review) {
  const message=reviewBlock(doc,review);
  if(message)throw httpError(409,message);
}

function projectPayloadFor(doc, access) {
  return { ...v2Payload(doc), access };
}

async function visibleDeliveryJobs(req,doc,access,taskId) {
  return (await deliveryJournal.list(doc.project.id))
    .filter(row=>(!taskId||row.taskId===taskId)&&(access.role==='owner'||row.actorId===req.actor?.id))
    .slice(0,20).map(jobRecord);
}

async function requireV2Idea(id) {
  if (!id) throw httpError(400, '缺少 idea 参数');
  const idea = await readV2Idea(id);
  if (!idea) throw httpError(404, '想法不存在：' + id);
  return idea;
}

// ── 应答工具 ──────────────────────────────────────────────────────
function send(res, status, body, type, headers = {}) {
  res.writeHead(status, {
    'Content-Type': type || 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    ...headers,
  });
  res.end(body);
}

function sendJson(res, status, value) {
  send(res, status, JSON.stringify(value));
}

function redirect(res, location, cookies = []) {
  res.writeHead(302, {
    Location: location,
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Set-Cookie': cookies,
  });
  res.end();
}

function readRawBody(req, limit = 2 * 1024 * 1024) {
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        tooLarge = true;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', () => tooLarge ? reject(httpError(413, '请求体过大')) : resolveBody(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}

function readBody(req) {
  if (Object.hasOwn(req, 'parsedBody')) return Promise.resolve(req.parsedBody);
  if (String(req.headers['transfer-encoding'] || '').toLowerCase().split(',').map((value) => value.trim()).includes('chunked')) {
    return Promise.reject(httpError(411, '请使用带 Content-Length 的 JSON 请求体'));
  }
  if (Number(req.headers['content-length']) > BODY_LIMIT) return Promise.reject(httpError(413, '请求体过大'));
  return new Promise((resolveBody, reject) => {
    const chunks = [];
    let size = 0;
    let tooLarge = false;
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > BODY_LIMIT) {
        tooLarge = true;
        return;
      }
      if (!tooLarge) chunks.push(chunk);
    });
    req.on('end', () => {
      if (tooLarge) return reject(httpError(413, '请求体过大'));
      const raw = Buffer.concat(chunks).toString('utf8');
      if (!raw.trim()) { req.parsedBody = {}; return resolveBody(req.parsedBody); }
      try {
        req.parsedBody = JSON.parse(raw);
        if (!req.parsedBody || typeof req.parsedBody !== 'object' || Array.isArray(req.parsedBody)) throw new Error('invalid body');
        resolveBody(req.parsedBody);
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
    const linked = await updateV2Project(doc.project.id, (current) => {
      current.github = repo;
      const owner = current.team.members.find((member) => member.login.toLowerCase() === repo.owner.toLowerCase());
      current.team.owner = owner?.name || repo.owner;
      current.team.ownerLogin = repo.owner;
      current.team.members = owner ? [owner] : [];
    });
    await syncProjectTeam(linked).catch(() => {});
    void ensureWebhookForDoc(linked).catch(() => {});
    try {
      await putGithubFile(repo.fullName, 'README.md', renderProjectReadme(linked), 'chore: init from Weft');
    } catch {
      /* README 推送失败不阻塞建仓 */
    }
    return { github: linked.github, error: null };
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
      ...old,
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

function filterChecks(doc,filters){
  const limit=Math.max(1,Math.min(20,Number(filters.limit)||10));
  return projectChecks(AGENT_DIR,doc,{...filters,limit});
}
async function mergeEvidence(doc,checks,review){
  const local=await projectChecks(AGENT_DIR,doc,{commit:checks.sha});
  const assessment=assessMergeEvidence(checks,local,review);
  const staleTasks=review?.pr?doc.framework.tasks.filter(task=>task.pull?.number===review.pr&&pullBaseline(doc,task)?.state==='stale'):[];
  const reasons=[...assessment.reasons];
  if(staleTasks.length)reasons.push('关联工作项的原交付基线已变化，请说明如何核对新版要求（'+staleTasks.slice(0,5).map(task=>task.id).join('、')+(staleTasks.length>5?' 等':'')+'）');
  const blocked=review&&reviewBlock(doc,review)||assessment.blocked;
  if(blocked&&!reasons.includes(blocked))reasons.push(blocked);
  return {...assessment,blocked,needsNote:reasons.length>0,reasons,local};
}
function assertMergeEvidence(evidence,note){
  if(evidence.blocked)throw httpError(409,evidence.blocked);
  if(evidence.needsNote&&!note)throw httpError(400,evidence.reasons.join('。')+'。请记录继续合并的理由。');
}
function matchesReview(pr,review){
  return Boolean(review.commit&&review.baseCommit&&pr.headSha===review.commit&&pr.baseSha===review.baseCommit&&pr.base===review.base);
}
function recordedMerge(pr,review){
  return review.status==='merged'&&reviewedMergeMatches(pr,review)&&pr.mergeCommit===review.mergeCommit?{merged:true,sha:pr.mergeCommit}:null;
}
async function recordCheck(doc,body,req,signal){
  if(!doc.github||!doc.workspace.enabled||doc.project.archived)throw httpError(409,'请先关联仓库并启用工作区');
  const branch=body.branch||doc.workspace.branch||doc.github.defaultBranch;
  const sandbox=agent.policyOf(doc).sandbox;
  const check=await checkBranch(doc.project.id,{branch,commit:body.commit,command:body.command,pr:body.pr,
    timeoutMs:Math.max(1000,Math.min(sandbox.maxCommandTimeoutMs,Number(body.timeoutMs)||120000)),
    maxOutputBytes:sandbox.maxOutputBytes,installOnly:!!body.installOnly,signal,repo:doc.github.fullName});
  return {check:await saveCheck(doc,check,{taskId:body.taskId,pr:body.pr,req,ownerOnly:true})};
}
async function saveCheck(doc,check,{taskId,pr,req,ownerOnly}={}){
  let saved;
  await updateV2Project(doc.project.id,async current=>{
    if(current.project.archived||current.github?.fullName!==doc.github?.fullName)throw httpError(409,'项目或仓库已变化');
    if(req){
      const access=projectAccess(current,req);
      if(access.role!=='owner'&&(ownerOnly||!current.framework.tasks.some(t=>t.id===taskId&&access.editTasks.includes(t.module)))){
        throw httpError(403,'检查授权已变更');
      }
      req.agentSignal?.throwIfAborted();
    }
    saved=await writeCheckEvidence(AGENT_DIR,current,check,{taskId,pr,agentCall:req?.agentCall});
    return false;
  });
  return saved;
}
async function closeForProject(doc,body,req){
  if(!doc.github||doc.project.archived)throw httpError(409,'项目不可操作');
  if(!Number.isSafeInteger(body.pr)||body.pr<1)throw httpError(422,'PR 编号无效');
  const pr=await getGithubPullRequest(doc.github.fullName,body.pr);
  if(pr.state!=='open')throw httpError(409,'PR 已关闭');
  const live=await requireProject(req,doc.project.id,'owner');
  if(live.doc.github?.fullName!==doc.github.fullName||live.doc.project.archived)throw httpError(409,'项目已变化');
  req.agentSignal?.throwIfAborted();
  const result=await closeGithubPullRequest(doc.github.fullName,body.pr);
  if(!result.closed)throw httpError(409,'GitHub 未确认关闭 PR');
  await updateV2Project(doc.project.id,current=>{
    if(current.github?.fullName!==doc.github.fullName)return false;
    for(const task of current.framework.tasks){
      if(task.aiRun?.pr===body.pr&&(!task.aiRun.repo||task.aiRun.repo===doc.github.fullName))task.aiRun.status='closed';
      if(task.pull?.repo===doc.github.fullName&&task.pull.number===body.pr)setTaskPull(task,doc.github.fullName,{...pr,state:'closed'});
    }
    if(matchesScaffoldPull(current.scaffold,doc.github.fullName,pr))current.scaffold.status='closed';
    current.github.pulls=current.github.pulls.filter(p=>p.number!==body.pr);
    appendReviewAudit(current,req,{id:'',pr:body.pr,commit:pr.headSha},'closed');
  });
  return result;
}
function captureApi(req){
  return async(path,method='POST',body={},query='',signal,viaApproval=null,agentCall=null)=>{
    signal?.throwIfAborted();
    let result,status;
    const fake={...req,method,parsedBody:body,projectContext:undefined,
      headers:{...req.headers,'x-weft-csrf':'1','content-length':'0'},socket:req.socket,agentSignal:signal,viaApproval,agentCall};
    const reply={writeHead(s){status=s;},end(data){result=data?JSON.parse(data):{};}};
    await requestContext.run(fake,()=>handleApi(fake,reply,new URL(path+query,'http://127.0.0.1')));
    if(status>=400)throw httpError(status,result.error);
    if(!result?.job)return result;
    for(;;){
      const job=readJob(result.job.id);
      if(job.status==='done')return job.result;
      if(job.status==='error')throw httpError(422,job.error.message);
      await delay(250,undefined,{signal});
    }
  };
}
function agentServices(req,actor,importRepo){
  const admin=()=>{if(githubOAuthRequired()&&!req.workspaceAdmin)throw httpError(403,'需要工作台管理员权限');};
  const capture=captureApi(req);
  const current=async(thread)=>{
    if(githubOAuthRequired())req.workspaceAdmin=await isWorkspaceAdmin(req.actor);
    if(thread.kind==='idea'){admin(); return {doc:await requireV2Idea(thread.ideaId),access:{role:'owner'}};}
    const live=await requireProject(req,thread.projectId);
    if(live.doc.project.archived)thread.archived=true;
    return live;
  };
  const services={
    actor,current,admin,model:agent.agentModel,access:doc=>projectAccess(doc,req),
    runAs:work=>requestContext.run(req,work),
    async forActor(original){
      if(!githubOAuthRequired()||!original||!/^[a-z0-9-]{1,39}$/i.test(original.login||''))return null;
      const portal=original.id==='portal:'+original.login.toLowerCase()&&hybridAuth()&&process.env.LOOM_PORTAL_LOGIN&&
        process.env.LOOM_GITHUB_ADMIN_LOGIN?.toLowerCase()===original.login.toLowerCase();
      const github=Number.isSafeInteger(original.id)&&original.id>0&&githubOAuthConfigured();
      if(!portal&&!github)return null;
      const identity={id:original.id,login:original.login,name:original.name,provider:portal?'portal':'github'};
      // Only a stored run actor can enter this internal path. The control request's
      // cookies and authorization never enter the resumed execution.
      const execution={[agentIdentity]:identity,actor:identity,headers:{},socket:{encrypted:false}};
      return agentServices(execution,original,importRepo);
    },
    names:thread=>thread.kind==='idea'?['get_project_state','get_idea','update_plan','ask_user','request_approval','evaluate_idea','transfer_idea_to_project']:
      agent.toolNames.filter(name=>!['get_idea','evaluate_idea','transfer_idea_to_project'].includes(name)&&
        (!['list_github_repos','import_repo','create_repo','link_repo'].includes(name)||!githubOAuthRequired()||req.workspaceAdmin)),
    accountForModels:(thread,work,onUsage)=>withModelScope(thread.kind==='idea'?thread.ideaId:thread.projectId,work,onUsage),
    async guard(doc,args){
      if(!doc.github||!Number.isSafeInteger(args.pr)||args.pr<1)return null;
      const review=doc.reviews.find(r=>r.pr===args.pr);
      if(!review||(args.reviewId&&review.id!==args.reviewId))return null;
      const pr=await getGithubPullRequest(doc.github.fullName,args.pr);
      const merged=recordedMerge(pr,review);
      if(merged)return {pr:pr.number,baseBranch:pr.base,merged};
      if(pr.merged)throw httpError(409,'GitHub 上的 PR 已合并，请核对合并提交并同步仓库');
      assertCurrentReview(doc,review);
      if(pr.state!=='open'||pr.base!==doc.github.defaultBranch||!matchesReview(pr,review))return null;
      const [checks,preview]=await Promise.all([getCommitChecks(doc.github.fullName,pr.headSha),getWorkspacePreview(doc.project.id,{repo:doc.github.fullName})]);
      const latest=await getGithubPullRequest(doc.github.fullName,args.pr);
      if(latest.state!=='open'||!matchesReview(latest,review))throw httpError(409,'检查期间 PR 已变化，请重新审核');
      const evidence=await mergeEvidence(doc,checks,review);
      const checking=exclusiveJobs.has(doc.project.id+':check');
      return {pr:pr.number,branch:pr.head,baseBranch:pr.base,head:pr.headSha,base:pr.baseSha,review:review.id,humanAt:review.human?.at||null,
        scope:review.scopeHash,title:safeText(pr.title,200),verdict:review.verdict,reviewSummary:safeText(review.summary,500),
        findingsCount:review.findings.length,partial:Boolean(review.stats?.partial),
        githubChecks:checks.items.slice(0,8).map(item=>({...item,name:safeText(item.name,150)})),
        githubCheckCount:checks.items.length,
        preview:{running:preview.running,current:preview.running&&preview.pr===pr.number&&preview.commit===pr.headSha},
        needsNote:evidence.needsNote,reasons:evidence.reasons,blocked:checking?'Weft 隔离检查仍在运行，请等待完成':evidence.blocked,
        checks:evidence.local.slice(0,8).map(checkSummary)};
    },
    async recentChecks(doc){return (await filterChecks(doc,{limit:5})).map(checkSummary);},
    async rejectMerge(thread,pending,note){
      const {guard,repo}=pending.details;
      if(!guard)return;
      await updateV2Project(thread.projectId,doc=>{
        if(projectAccess(doc,req).role!=='owner')throw httpError(403,'只有项目负责人可以复核');
        const review=doc.reviews.find(r=>r.id===guard.review);
        if(!review||doc.project.archived||doc.github?.fullName!==repo||review.status==='merged'||
          review.commit!==guard.head||review.baseCommit!==guard.base||doc.reviews.find(r=>r.pr===review.pr)?.id!==review.id||
          reviewBlock(doc,review)||!unchangedHumanReview(review,pending))return false;
        recordHumanReview(doc,req,review,false,note,'approval');
      });
    },
    async execute(name,args,{thread,doc,access,signal,note,approval,agentCall}){
      signal.throwIfAborted();
      const guard=approval?.details.guard;
      const invoke=(path,method,body,query)=>capture(path,method,body,query,signal,null,agentCall);
      const project=thread.projectId,p='/api/v2/project',body={...args,project};
      const query='?id='+encodeURIComponent(project||'');
      const needsRepo=()=>{if(!doc.github)throw httpError(409,'请先关联 GitHub 仓库');return doc.github.fullName;};
      if(name==='get_github_summary')return {github:doc.github,workspace:doc.workspace};
      if(name==='list_github_repos'){admin();const value=await invoke('/api/v2/github/repos','GET');return {repos:(value.repos||[]).filter(r=>args.filter!=='own'||r.owner===value.login)};}
      if(name==='get_pr_diff'){
        if(access.role!=='owner')throw httpError(403,'需要负责人权限');
        const result=await invoke(p+'/review/diff','GET',{},query+'&pr='+Number(args.pr)+'&page='+(args.page||1));
        const files=result.files.filter(file=>!isSensitivePreviewPath(file.filename));
        return {...result,files,omitted:result.files.length-files.length};
      }
      if(name==='list_workspace_files'||name==='read_workspace_file'){
        if(!doc.workspace.enabled)throw httpError(409,'请先启用项目工作区');
        return name==='list_workspace_files'?listWorkspaceFiles(project):readWorkspaceFile(project,args.path);
      }
      if(name==='list_checks')return {checks:(await filterChecks(doc,args)).map(c=>({...checkSummary(c),command:c.command?.slice(0,120)}))};
      if(name==='evaluate_idea')return invoke('/api/v2/ideas/analyze','POST',{idea:thread.ideaId});
      if(name==='transfer_idea_to_project'){
        if(args.createRepo!==undefined&&typeof args.createRepo!=='boolean')throw httpError(422,'建仓策略无效');
        const result=await invoke('/api/v2/ideas/transfer','POST',{idea:thread.ideaId,name:args.name,createRepo:args.createRepo===true});
        const linked=await agent.ensureThread(await requireV2Doc(result.project.id));
        thread.archived=true;thread.projectId=result.project.id;
        await appendAgent(thread,null,'thread.updated',{kind:'system'},{archived:true});
        return {...result,threadId:linked.id};
      }
      if(name==='analyze_repository'&&!args.apply){
        const repo=needsRepo(),ai=await requireV2Ai();
        const [tree,readme]=await Promise.all([getGithubRepoTree(repo,doc.github.defaultBranch),getGithubReadme(repo)]);
        const result=await ai.analyzeRepository({repo,tree:tree.slice(0,400),readme,languages:{},existing:doc.framework});
        return {draft:result.analysis};
      }
      if(name==='implement_task'){
        if(!doc.delivery?.baseline)throw httpError(409,'请先确认当前版本的开发基线');
        return invoke(p+'/ai-task','POST',{...body,task:args.taskId,branch:args.baseBranch,instruction:args.instruction||'根据任务验收标准实施'});
      }
      if(name==='scaffold_project'){
        if(!doc.delivery?.baseline)throw httpError(409,'请先确认当前版本的开发基线');
        return invoke(p+'/scaffold','POST',{...body,confirmForce:args.force===true});
      }
      if(name==='run_checks'||name==='install_dependencies'){
        const {check}=await invoke(p+'/checks','POST',{...body,installOnly:name==='install_dependencies'});
        return {check:{...check,outputTail:check.outputTail?.slice(-2000),truncated:check.truncated||check.outputTail?.length>2000}};
      }
      if(name==='close_pr')return closeForProject(doc,args,{...req,agentSignal:signal});
      if(name==='merge_pr'){
        if(!guard||approval.status!=='approved'||guard.pr!==args.pr)throw httpError(409,'请先取得负责人批准');
        const result=await capture(p+'/review/merge','POST',{project,review:guard.review,note},'',signal,approval,agentCall);
        return {merged:result.merged,pr:args.pr,base:guard.baseBranch};
      }
      if(name==='create_issue'){
        const repo=needsRepo();
        let issue;
        await updateV2Project(project,async live=>{
          const permission=projectAccess(live,req),task=live.framework.tasks.find(t=>t.id===args.taskId);
          if(!task)throw httpError(404,'任务不存在');
          if(live.project.archived||live.github?.fullName!==repo)throw httpError(409,'项目或仓库已变化');
          if(permission.role!=='owner'&&!permission.editTasks.includes(task.module))throw httpError(403,'没有任务编辑权限');
          if(task.issue){issue={number:task.issue,url:'https://github.com/'+repo+'/issues/'+task.issue};return false;}
          signal.throwIfAborted();
          issue=await createGithubIssue(repo,{title:task.title,body:[task.note,...task.acceptance].join('\n')});
          task.issue=issue.number;
        });
        return {issue};
      }
      if(name==='sync_github'){
        const result=await invoke(p+'/github/sync','POST',body);
        if(args.workspace&&doc.workspace.enabled)await invoke(p+'/workspace/sync','POST',body);
        return result;
      }
      if(name==='import_repo'){
        admin();
        if(!/^[\w.-]+\/[\w.-]+$/.test(args.repo||''))throw httpError(422,'仓库应为 owner/repo');
        const result=await importRepo(args.repo);
        const {doc}=await requireProject(req,result.projectId);
        return {...result,threadId:(await agent.ensureThread(doc)).id};
      }
      if(name==='delete_project'){
        const result=await invoke(p+'/delete','DELETE',{id:project});
        thread.archived=true;
        await appendAgent(thread,null,'thread.updated',{kind:'system'},{archived:true});
        return result;
      }
      if(name==='archive_project'||name==='unarchive_project'){
        const archived=name==='archive_project';
        const result=await invoke(p+'/archive','POST',{id:project,archived});
        thread.archived=archived;
        return result;
      }
      const routes={analyze_repository:['/analyze-repo'],review_pr:['/review'],start_preview:['/workspace/preview'],
        stop_preview:['/workspace/preview','DELETE',query],create_repo:['/github/create'],link_repo:['/github/link'],
        delete_repo:['/github/repository','DELETE'],enable_workspace:['/workspace'],sync_workspace:['/workspace/sync']};
      const route=routes[name];
      if(!route)throw httpError(422,'该工具不可用');
      if(name==='create_repo')body.private=args.private!==false;
      const result=await invoke(p+route[0],route[1]||'POST',body,route[2]||'');
      // Preview capabilities and generated file maps never enter prompts/events.
      if(name.endsWith('_preview')){
        const preview=result.preview||result;
        return {running:Boolean(preview.running),branch:preview.branch,pr:preview.pr,commit:preview.commit};
      }
      if(name==='delete_repo')return {deleted:result.deleted,fullName:result.repository};
      return result;
    },
  };
  return services;
}

async function handleAgent(req,res,url,importRepo){
  const {pathname:path,searchParams:q}=url;
  const method=req.method;
  const actor={kind:'user',id:req.actor?.id,login:req.actor?.login||'本地用户',name:req.actor?.name||'本地用户'};
  const services=agentServices(req,actor,importRepo);
  const {current,admin}=services;
  const threadPath='/api/v2/agent/threads';
  if(path===threadPath&&method==='GET'){
    const includeArchived=q.get('includeArchived')==='1',kind=q.get('kind');
    const projects=kind==='idea'?[]:await listV2Projects({includeArchived,actor:req.actor,includeUnassigned:req.workspaceAdmin});
    const ideas=kind!=='project'&&(!githubOAuthRequired()||req.workspaceAdmin)?await listV2Ideas({includeArchived}):[];
    const threads=(await Promise.all([...projects.map(async p=>agent.ensureThread(await requireV2Doc(p.id))),...ideas.map(async i=>agent.ensureThread(await requireV2Idea(i.id),'idea'))]))
      .filter(t=>includeArchived||!t.archived).sort((a,b)=>String(b.updatedAt).localeCompare(a.updatedAt)).slice(0,Math.min(100,Math.max(1,Number(q.get('limit'))||50)));
    const groups={needsYou:[],active:[],recent:[],archived:[]};
    for(const t of threads){
      const run=t.activeRunId?await agent.get('runs',t.activeRunId):null;
      t.runStatus=run?.status;
      (t.archived?groups.archived:run?.pending||['failed','paused_budget'].includes(run?.status)?groups.needsYou:run?.status==='running'?groups.active:groups.recent).push(t);
    }
    return sendJson(res,200,{threads,groups});
  }
  if(path===threadPath&&method==='POST'){
    const body=await readBody(req);
    if(body.kind==='idea'){
      admin();const idea=await createV2Idea(body);return sendJson(res,201,{thread:await agent.ensureThread(idea,'idea'),idea});
    }
    if(body.kind!=='project')throw httpError(422,'请选择想法或项目');
    const doc=await createV2Project({idea:body.idea,name:body.name,actor:req.actor});
    return sendJson(res,201,{thread:await agent.ensureThread(doc),project:v2Payload(doc)});
  }
  if(path===threadPath+'/import'&&method==='POST'){
    admin();const body=await readBody(req);
    if(!/^[\w.-]+\/[\w.-]+$/.test(body.repo||''))throw httpError(422,'仓库应为 owner/repo');
    const r=await importRepo(body.repo);
    const {doc,access}=await requireProject(req,r.projectId);
    return sendJson(res,r.skipped?200:201,{thread:await agent.ensureThread(doc),project:projectPayloadFor(doc,access)});
  }
  const route=/^\/api\/v2\/agent\/(threads|runs|approvals|questions)\/([^/]+)(?:\/([^/]+))?$/.exec(path);
  if(!route)throw httpError(404,'智能体入口不存在');
  const [,kind,key,action]=route;
  const thing=await agent.get(kind==='approvals'||kind==='questions'?'pending':kind,key);
  let thread=kind==='threads'?thing:thing?await agent.get('threads',thing.threadId):null;
  if(kind==='threads'&&/^t_[a-f0-9]{8}$/.test(key)){
    const ideaId=q.get('idea');
    if(ideaId&&ideaId==='i_'+key.slice(2)){admin();thread=await agent.ensureThread(await requireV2Idea(ideaId),'idea');}
    else if(!thread||thread.kind!=='project'){
      const doc=await readV2Project('p_'+key.slice(2));
      if(doc&&(!thread||q.get('project')===doc.project.id)){projectAccess(doc,req);thread=await agent.ensureThread(doc);}
    }
  }
  if(!thread)throw httpError(404,'会话或运行不存在');
  const {doc,access}=await current(thread);
  if(kind==='runs'&&thing.status==='running'){
    const snap=await agent.snapshotThread({...thread,activeRunId:thing.id},{tail:0});
    Object.assign(thing,snap.run);
  }
  if(kind==='threads'){
    thread.archived=!!(thread.customArchived||doc.project?.archived||doc.archived||(thread.kind==='idea'&&doc.projectId));
    if(method==='GET'&&action==='events'){
      const authorize=async()=>{
        if(githubOAuthRequired()&&!agent.sameActor(actor,await requestIdentity(req)))throw httpError(401,'登录已过期');
        return current(thread);
      };
      const value=await agent.streamEvents(req,res,url,thread,authorize);
      if(value!==undefined)return sendJson(res,200,value);
      return;
    }
    if(method==='GET'&&!action){
      const after=q.has('eventsAfter')?Math.max(0,Number(q.get('eventsAfter'))||0):undefined;
      const tail=Math.min(500,Math.max(0,Number(q.get(after===undefined?'eventsTail':'eventsLimit')??200)||0));
      const snapshot=await agent.snapshotThread(thread,{after,tail});
      const usage=await modelUsage(thread.kind==='idea'?thread.ideaId:thread.projectId).catch(()=>null);
      const live=await current(thread);
      return sendJson(res,200,{...snapshot,modelUsage:usage,
        ...(thread.kind==='project'?{project:projectPayloadFor(live.doc,live.access),stage:live.doc.project.step,policy:agent.policyOf(live.doc),checks:await filterChecks(live.doc,{})}:{idea:live.doc})});
    }
    if(method==='PATCH'&&!action){
      const body=await readBody(req);
      if(access.role!=='owner')throw httpError(403,'需要负责人权限');
      if(body.title!==undefined){if(typeof body.title!=='string'||!body.title.trim()||body.title.length>80)throw httpError(422,'标题无效');thread.title=thread.customTitle=safeText(body.title);}
      if(typeof body.archived==='boolean'){
        thread.customArchived=body.archived;
        thread.archived=body.archived||Boolean(doc.project?.archived||doc.archived||doc.projectId);
      }
      await appendAgent(thread,null,'thread.updated',actor,{title:thread.title,archived:thread.archived});
      return sendJson(res,200,{thread});
    }
    if(method==='POST'&&action==='turns'){
      const body=await readBody(req);
      const runId=thread.activeRunId;
      const prior=runId?await agent.get('runs',runId):null;
      if(body.questionId){
        const question=await agent.get('pending',body.questionId);
        if(question?.kind!=='question'||question.threadId!==thread.id)throw httpError(404,'问题不存在');
        if(question.decisionKey&&question.decisionKey===body.idempotencyKey&&agent.sameActor(question.resolvedBy,actor)){
          return sendJson(res,202,{ok:true,runId:question.runId,threadId:thread.id,resumed:true,idempotent:true});
        }
        if(question.id!==prior?.pending?.id||prior.status!=='waiting_user')throw httpError(409,'该问题已处理，请刷新会话');
      }
      if(prior?.status==='waiting_user'&&prior.pending&&typeof body.message==='string'&&body.message.trim()&&
        (body.questionId||!(body.idempotencyKey&&body.idempotencyKey===prior.clientKey))){
        const {run}=await agent.resume(thread,runId,{message:body.message,idempotencyKey:body.idempotencyKey},services,prior.pending.id);
        return sendJson(res,202,{ok:true,runId:run.id,threadId:thread.id,resumed:true});
      }
      if(body.questionId)throw httpError(422,'请输入回答后发送');
      const run=await agent.start(thread,{...body,resumeOf:undefined},services);
      return sendJson(res,202,{ok:true,runId:run.id,threadId:thread.id,accepted:true});
    }
  }else if(kind==='runs'){
    if(method==='GET'&&!action)return sendJson(res,200,thing);
    if(method==='POST'&&action==='cancel')return sendJson(res,202,{ok:true,runId:key,status:await agent.cancel(thread,key,services)});
    if(method==='POST'&&action==='continue'){
      let {run,restart,execution}=await agent.resume(thread,key,await readBody(req),services);
      if(restart)run=await agent.start(thread,{message:'从中断的执行继续。先检查项目、分支和已有产物；不要重复之前可能已经成功的写入。',resumeOf:key},execution,actor);
      return sendJson(res,202,{runId:run.id});
    }
  }else if(method==='POST'&&((kind==='approvals'&&!action&&key.startsWith('ap_'))||(kind==='questions'&&action==='answers'&&key.startsWith('q_')))){
    const {run,idempotent}=await agent.resume(thread,thing.runId,await readBody(req),services,key);
    return sendJson(res,202,{ok:true,runId:run.id,...(idempotent?{idempotent}:{}),...(kind==='approvals'?{approval:await agent.get('pending',key)}:{})});
  }
  throw httpError(404,'智能体入口不存在');
}

async function handleApi(req, res, url) {
  req.agentSignal?.throwIfAborted();
  const path = url.pathname;
  const method = req.method;
  if (!['GET', 'HEAD', 'OPTIONS'].includes(method) && path !== '/api/github/webhook') {
    const origin = String(req.headers.origin || '');
    if (!origin) {
      if (req.headers['x-weft-csrf'] !== '1') throw httpError(403, '缺少请求来源校验，请从 Weft 页面重试');
    } else {
      const allowed = new Set([new URL(publicBaseUrl()).origin]);
      const proto = String(req.headers['x-forwarded-proto'] || (req.socket.encrypted ? 'https' : 'http')).split(',')[0].trim();
      if (req.headers.host) {
        try { allowed.add(new URL(proto + '://' + req.headers.host).origin); } catch { /* invalid Host is not allowed */ }
      }
      allowed.add('http://127.0.0.1:3410');
      allowed.add('http://localhost:3410');
      if (!allowed.has(origin)) throw httpError(403, '请在 Weft 页面内发起此操作');
    }
  }

  if (path === '/api/v2/auth/status' && method === 'GET') {
    const session = await sessionStatus(req);
    return sendJson(res, 200, { ...session, workspaceAdmin: await isWorkspaceAdmin(session.user) });
  }

  if (path === '/api/v2/auth/github/start' && method === 'GET') {
    if (!githubOAuthConfigured()) throw httpError(503, 'GitHub OAuth 尚未配置');
    const requested = url.searchParams.get('next') || '';
    const next = requested.startsWith('#/') && requested.length <= 512 && !/[\r\n]/.test(requested) ? requested : '#/';
    const { state, cookie } = oauthStateCookie(req, next);
    return redirect(res, githubAuthorizationUrl(state), [cookie]);
  }

  if (path === '/api/v2/auth/github/callback' && method === 'GET') {
    const state = verifyOAuthState(req, url.searchParams.get('state'));
    const code = url.searchParams.get('code');
    if (!state || !code) return redirect(res, '/?login_error=state', clearOAuthCookies(req).slice(1));
    try {
      const user = await exchangeGithubCode(code);
      return redirect(res, '/' + state.next, [...clearOAuthCookies(req).slice(1), githubSessionCookie(req, user)]);
    } catch {
      return redirect(res, '/?login_error=oauth', clearOAuthCookies(req).slice(1));
    }
  }

  if (path === '/api/v2/auth/logout' && method === 'POST') {
    res.writeHead(204, { 'Cache-Control': 'no-store', 'Set-Cookie': clearOAuthCookies(req) });
    return res.end();
  }

  if (githubOAuthRequired() && path !== '/api/github/webhook') {
    if (!githubOAuthConfigured()&&!hybridAuth()) throw httpError(503, 'GitHub OAuth 尚未配置');
    req.actor = req[agentIdentity] || await requestIdentity(req);
    if (!req.actor) throw httpError(401, hybridAuth()?'请先登录 Weft':'请先使用 GitHub 账号登录 Weft');
    const isJobRead = method === 'GET' && path.startsWith('/api/ai/jobs/');
    if (!path.startsWith('/api/v2/') && !isJobRead) throw httpError(404, '此入口仅用于单人工作台');
    const sharedAdministration = /^\/api\/v2\/(settings|github|fs|ideas?)(\/|$)/.test(path) ||
      ['/api/v2/project/github/create', '/api/v2/project/github/link'].includes(path);
    req.workspaceAdmin = await isWorkspaceAdmin(req.actor);
    if (sharedAdministration && !req.workspaceAdmin && !(path === '/api/v2/settings' && method === 'GET')) {
      if (!await isWorkspaceAdminConfigured()) throw httpError(403, '尚未配置工作台管理员。请设置 LOOM_GITHUB_ADMIN_LOGIN，或先连接用于管理 GitHub 的账号');
      throw httpError(403, '此入口仅对工作台管理员开放');
    }
  }

  if ((path === '/api/v2/project' || path.startsWith('/api/v2/project/')) && method === 'GET') {
    const id = url.searchParams.get('id') || url.searchParams.get('project');
    if (id) req.projectContext = await requireProject(req, id);
  } else if (method === 'POST' && /^\/api\/v2\/(project|clarify|framework|architecture|progress)\//.test(path)) {
    const body = await readBody(req);
    const id = path === '/api/v2/project/archive' ? body.id : body.project;
    if (id && githubOAuthRequired()) {
      const permission = ['/api/v2/project/team/acknowledge', '/api/v2/project/agent'].includes(path) ? 'view'
        : path === '/api/v2/project/agent/apply' ? 'owner'
        : path === '/api/v2/project/module' ? 'editModules'
        : ['/api/v2/project/tasks', '/api/v2/project/ai-task','/api/v2/project/task-delivery'].includes(path) ? 'editTasks'
          : 'owner';
      req.projectContext = await requireProject(req, id, permission);
    }
  }

  const boardRoute = path === '/api/v2/project/board';
  if (boardRoute && ['GET','PATCH'].includes(method)) {
    const body=method==='PATCH'?await readBody(req):{};
    const {doc,access}=await requireProject(req,body.project||url.searchParams.get('project'));
    if(method==='GET')return sendJson(res,200,{tasks:doc.framework.tasks,board:doc.board||{activity:[],read:{}},access,rev:doc.delivery?.versions.tasks.rev||0});
    const next=await updateV2Project(doc.project.id,current=>{
      if(current.project.archived)throw httpError(409,'归档项目只读');
      if((body.items||body.import||body.rank||body.remove)&&body.expectedRev!==(current.delivery?.versions.tasks.rev||0))throw httpError(409,'工作项已更新，请刷新后重试');
      if(body.plan&&(body.expectedBoardRev!==(current.board?.rev||0)||body.expectedRev!==(current.delivery?.versions.tasks.rev||0)))throw httpError(409,'交付计划或工作项已更新，请刷新后重试');
      updateBoard(current,body,projectAccess(current,req));
    });
    return sendJson(res,200,projectPayloadFor(next,projectAccess(next,req)));
  }

  if(path==='/api/v2/project/github/issues/import'&&['GET','POST'].includes(method)){
    const body=method==='POST'?await readBody(req):{};
    const {doc,access}=await requireProject(req,body.project||url.searchParams.get('project')||url.searchParams.get('id'),'owner');
    if(method==='GET'){
      const page=Number(url.searchParams.get('page')||1);
      return sendJson(res,200,await previewIssueImport(doc,access,page));
    }
    const next=await importIssues({doc,accessFor:live=>projectAccess(live,req),repo:body.repo,module:body.module,numbers:body.numbers,expectedRev:body.expectedRev});
    return sendJson(res,200,projectPayloadFor(next,projectAccess(next,req)));
  }

  if(path==='/api/v2/project/task-delivery'&&['GET','POST'].includes(method)){
    const body=method==='POST'?await readBody(req):{};
    const {doc,access}=await requireProject(req,body.project||url.searchParams.get('project'));
    const key=body.task||url.searchParams.get('task');
    const task=doc.framework.tasks.find(t=>t.id===key);
    if(!task)throw httpError(404,'工作项不存在');
    if(method==='GET'){
      if(url.searchParams.get('view')==='evidence')return sendJson(res,200,taskEvidence({...doc,checks:await projectChecks(AGENT_DIR,doc)},task));
      return sendJson(res,200,{markdown:taskHandoff(doc,task),baseline:doc.baseline.revs});
    }
    if(doc.project.archived||!doc.github)throw httpError(409,'请先关联仓库并确认项目处于活跃状态');
    if(access.role!=='owner'&&!access.editTasks.includes(task.module))throw httpError(403,'需要此工作项的编辑权限');
    if(!Number.isSafeInteger(body.pr)||body.pr<1)throw httpError(422,'请输入有效的 PR 编号');
    const repo=doc.github.fullName;
    const pr=await getGithubPullRequest(repo,body.pr);
    if(pr.number!==body.pr||!pr.head||!pr.base||!/^[a-f0-9]{40}$/i.test(pr.headSha))throw httpError(422,'GitHub 未返回可绑定的 PR');
    const next=await updateV2Project(doc.project.id,current=>{
      const permission=projectAccess(current,req),row=current.framework.tasks.find(t=>t.id===key);
      if(!row||current.project.archived||current.github?.fullName!==repo)throw httpError(409,'工作项或仓库已变化');
      if(permission.role!=='owner'&&!permission.editTasks.includes(row.module))throw httpError(403,'需要此工作项的编辑权限');
      if(row.pull&&(row.pull.repo!==repo||row.pull.number!==pr.number)&&permission.role!=='owner')throw httpError(403,'只有负责人可以替换已关联的 PR');
      if(JSON.stringify(row.pull)!==JSON.stringify(task.pull))throw httpError(409,'PR 关联已更新，请刷新工作项');
      setTaskPull(row,repo,pr,current.delivery?.baseline);
      cacheOpenPull(current,pr,{title:pr.title,user:pr.user,head:pr.head,base:pr.base,headSha:pr.headSha,baseSha:pr.baseSha});
    });
    return sendJson(res,200,projectPayloadFor(next,projectAccess(next,req)));
  }

  const artifactMatch=/^\/api\/v2\/project\/artifacts\/([a-z]+)$/.exec(path);
  if(artifactMatch&&['GET','PATCH'].includes(method)){
    const body=method==='PATCH'?await readBody(req):{};
    const {doc}=await requireProject(req,body.project||url.searchParams.get('project'));
    if(method==='GET')return sendJson(res,200,artifact(doc,artifactMatch[1]));
    const next=await updateV2Project(doc.project.id,current=>{
      if(current.project.archived)throw httpError(409,'归档项目只读');
      return patchArtifact(current,artifactMatch[1],body,projectAccess(current,req));
    });
    return sendJson(res,200,{ok:true,...artifact(next,artifactMatch[1])});
  }
  if(path==='/api/v2/project/history'&&['GET','POST'].includes(method)){
    const body=method==='POST'?await readBody(req):{};
    const {doc}=await requireProject(req,body.project||url.searchParams.get('project'),method==='POST'?'owner':'view');
    const rev=Number(body.rev??url.searchParams.get('rev')??doc.delivery?.rev??0);
    if(method==='GET'){
      const value=await getSnapshot(AGENT_DIR,doc,rev);
      if(!value)throw httpError(404,'该版本没有可读取的快照');
      return sendJson(res,200,value);
    }
    const next=await updateV2Project(doc.project.id,async current=>{
      if(projectAccess(current,req).role!=='owner'||current.project.archived)throw httpError(403,'只有活跃项目负责人可恢复草稿');
      if(body.expectedRev!==current.delivery?.rev)throw httpError(409,'项目版本已变化');
      const value=await getSnapshot(AGENT_DIR,current,rev);
      if(!value)throw httpError(404,'该版本没有恢复快照');
      restore(current,value);
    });
    return sendJson(res,200,projectPayloadFor(next,projectAccess(next,req)));
  }
  if(path==='/api/v2/project/policy'&&['GET','PATCH'].includes(method)){
    const body=method==='PATCH'?await readBody(req):{};
    const {doc}=await requireProject(req,body.project||url.searchParams.get('project'),method==='PATCH'?'owner':'view');
    if(method==='GET')return sendJson(res,200,{policy:agent.policyOf(doc)});
    const next=await updateV2Project(doc.project.id,current=>{
      if(projectAccess(current,req).role!=='owner'||current.project.archived)throw httpError(403,'需要活跃项目负责人权限');
      const policy=agent.policyOf(current);
      if(body.mode!==undefined&&!['auto','stepwise'].includes(body.mode))throw httpError(422,'执行模式无效');
      if(body.baselineApproval!==undefined&&!['auto','confirm'].includes(body.baselineApproval))throw httpError(422,'确认策略无效');
      if(body.github!==undefined&&typeof body.github?.autoCreateRepo!=='boolean')throw httpError(422,'GitHub 策略无效');
      if(body.sandbox!==undefined&&(!Number.isInteger(body.sandbox?.maxCommandTimeoutMs)||body.sandbox.maxCommandTimeoutMs<1000||body.sandbox.maxCommandTimeoutMs>120000||
         !Number.isInteger(body.sandbox.maxOutputBytes)||body.sandbox.maxOutputBytes<1024||body.sandbox.maxOutputBytes>32768))throw httpError(422,'隔离检查配置无效');
      for(const k of ['mode','baselineApproval','github','sandbox'])if(body[k]!==undefined) policy[k]=body[k];
      current.policy=policy;
    });
    const thread=await agent.ensureThread(next);
    await appendAgent(thread,null,'policy.updated',{kind:'user',login:req.actor?.login},{before:agent.policyOf(doc),after:next.policy});
    return sendJson(res,200,{policy:next.policy});
  }
  if(path==='/api/v2/project/checks'&&['GET','POST'].includes(method)){
    const body=method==='POST'?await readBody(req):{};
    const {doc}=await requireProject(req,body.project||url.searchParams.get('project'),method==='POST'?'owner':'view');
    if(method==='GET')return sendJson(res,200,{checks:await filterChecks(doc,Object.fromEntries(url.searchParams))});
    if(!doc.github||!doc.workspace.enabled||doc.project.archived)throw httpError(409,'请先关联仓库并启用工作区');
    if(!body.installOnly&&!validCheckCommand(body.command))throw httpError(422,'请输入不含凭据的检查命令，最多 500 字符');
    if(body.commit!==undefined&&!/^[a-f0-9]{40}$/.test(body.commit))throw httpError(422,'请输入完整的提交 SHA');
    if(body.pr!==undefined&&(!Number.isSafeInteger(body.pr)||body.pr<1||!body.commit))throw httpError(422,'PR 检查需要有效的 PR 编号和完整提交 SHA');
    if(body.taskId!==undefined&&!doc.framework.tasks.some(t=>t.id===body.taskId))throw httpError(422,'工作项不存在');
    const job=startExclusiveJob('v2:check',doc.project.id+':check',async journal=>{
      const {doc:current}=await requireProject(req,doc.project.id,'owner');
      if(current.project.archived||current.github?.fullName!==doc.github?.fullName)throw httpError(409,'项目或仓库已变化');
      let branch=body.branch||current.workspace.branch||current.github.defaultBranch;
      let commit;
      if(body.pr){
        const pr=await getGithubPullRequest(current.github.fullName,body.pr);
        if(pr.state!=='open'||pr.headSha!==body.commit)throw httpError(409,'PR 已更新或关闭，请刷新代码审核页');
        branch=pr.head;
        commit=pr.headSha;
      }else{
        commit=await getGithubBranchSha(current.github.fullName,branch);
        if(body.commit&&body.commit!==commit)throw httpError(409,'分支已更新，请刷新后重试');
      }
      if(!/^[a-f0-9]{40}$/.test(commit))throw httpError(502,'GitHub 未返回有效的提交 SHA');
      await journal.checkpoint('checking',{branch,commit});
      const result=await recordCheck(current,{...body,branch,commit},req,req.agentSignal);
      await journal.checkpoint('saved',{branch:result.check.branch,commit:result.check.commit});
      return result;
    },{project:doc.project.id,repo:doc.github.fullName,taskId:body.taskId,pr:body.pr});
    return sendJson(res,202,{ok:true,job:readJob(job.id)});
  }
  const checkLogRoute=/^\/api\/v2\/project\/checks\/(ck_[a-f0-9]{8})\/log$/.exec(path);
  if(checkLogRoute&&method==='GET'){
    const project=url.searchParams.get('project');
    const {doc}=await requireProject(req,project,'owner');
    const log=await checkLog(AGENT_DIR,doc,checkLogRoute[1]);
    if(log===null)throw httpError(404,'没有可用的检查日志');
    const {doc:live}=await requireProject(req,project,'owner');
    if(live.github?.fullName!==doc.github?.fullName)throw httpError(409,'项目仓库已变化');
    return send(res,200,log,'text/plain; charset=utf-8',{'Content-Disposition':'attachment; filename="weft-'+checkLogRoute[1]+'.log"'});
  }
  if(path==='/api/v2/project/delivery-jobs'&&method==='GET'){
    const {doc,access}=req.projectContext||await requireProject(req,url.searchParams.get('project'));
    return sendJson(res,200,{jobs:await visibleDeliveryJobs(req,doc,access,url.searchParams.get('task'))});
  }
  if(path==='/api/v2/project/delivery-jobs/reconcile'&&method==='POST'){
    const body=await readBody(req);
    const {doc}=await requireProject(req,body.project,'owner');
    if(doc.project.archived)throw httpError(409,'归档项目只读');
    const row=await deliveryJournal.read(body.job);
    if(!row||row.project!==doc.project.id||row.repo!==doc.github?.fullName||!row.branch||!row.base||!['v2:ai-task','v2:scaffold'].includes(row.kind))throw httpError(404,'找不到可核对的交付作业');
    if(row.status==='running'||row.stage==='saved')throw httpError(409,'作业正在运行或已经保存，无需找回');
    const targetRepo=doc.github.fullName;
    const pr=row.pr?await getGithubPullRequest(targetRepo,row.pr):await findPullByBranch(targetRepo,row.branch,row.base);
    if(!pr)throw httpError(409,'GitHub 未找到此分支的 PR。请打开对应分支核对是否已有提交。');
    if(pr.head!==row.branch||pr.base!==row.base||pr.headRepo.toLowerCase()!==targetRepo.toLowerCase()||
      !/^[a-f0-9]{40}$/i.test(pr.headSha))throw httpError(409,'PR 与已记录的仓库或分支不一致');
    const next=await updateV2Project(doc.project.id,current=>{
      if(current.project.archived||current.github?.fullName!==targetRepo||projectAccess(current,req).role!=='owner')throw httpError(409,'项目、仓库或权限已变化');
      if(row.kind==='v2:scaffold'){
        if(current.scaffold&&current.scaffold.pr!==pr.number)throw httpError(409,'已有另一份框架 PR，未覆盖');
        if(current.scaffold?.pr===pr.number)return false;
        if(!current.scaffold)current.scaffold={status:pr.merged?'merged':pr.state==='closed'?'closed':'pr_open',at:new Date().toISOString(),
          branch:pr.head,pr:pr.number,prUrl:pr.url,commit:pr.headSha};
        cacheOpenPull(current,pr,{title:pr.title,head:pr.head,base:pr.base,headSha:pr.headSha});
      }else{
        const task=current.framework.tasks.find(task=>task.id===row.taskId);
        if(!task)throw httpError(404,'关联工作项不存在');
        if(task.pull&&(task.pull.repo!==targetRepo||task.pull.number!==pr.number))throw httpError(409,'已有另一条关联 PR，未覆盖');
        if(task.pull?.number===pr.number)return false;
        if(task.aiRun?.pr&&task.aiRun.pr!==pr.number)throw httpError(409,'已有另一条 AI 交付记录，未覆盖');
        setTaskPull(task,targetRepo,pr,row.baseline?{revs:row.baseline}:undefined);
      }
      if(pr.state==='open'&&!current.github.pulls.some(item=>item.number===pr.number))current.github.pulls.unshift(pr);
      appendReviewAudit(current,req,{id:'',pr:pr.number,commit:pr.headSha},'reconciled');
    });
    return sendJson(res,200,{pr:pr.number,project:projectPayloadFor(next,projectAccess(next,req))});
  }
  if(path==='/api/v2/project/review/close'&&method==='POST'){
    const body=await readBody(req);
    const {doc}=await requireProject(req,body.project,'owner');
    return sendJson(res,200,await closeForProject(doc,body,req));
  }
  if(path==='/api/v2/doctor'&&method==='GET'){
    if(githubOAuthRequired()&&!req.workspaceAdmin)throw httpError(403,'需要工作台管理员权限');
    return sendJson(res,200,{ai:{configured:aiConfigured()},github:{connected:!!(await githubStatus()).connected},
      data:{projects:(await listV2Projects({includeArchived:true})).length},
      runs:{total:(await agent.list('runs')).length},storage:'json/jsonl'});
  }

  if(path.startsWith('/api/v2/agent/')){
    return await handleAgent(req,res,url,importGithubOne);
  }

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
    const event = String(req.headers['x-github-event'] || '');
    if (event === 'ping') return sendJson(res, 200, { ok: true, event, ignored: true });
    const delivery = String(req.headers['x-github-delivery'] || '').trim();
    if (delivery && seenWebhookDeliveries.has(delivery)) return sendJson(res, 202, { ok: true, event, duplicate: true });
    if (delivery) {
      seenWebhookDeliveries.add(delivery);
      if (seenWebhookDeliveries.size > 10000) seenWebhookDeliveries.delete(seenWebhookDeliveries.values().next().value);
    }
    if (!['push', 'pull_request', 'issues'].includes(event)) return sendJson(res, 202, { ok: true, event, ignored: true });
    const fullName = payload && payload.repository && payload.repository.full_name;
    if (fullName) void syncProjectByRepo(fullName,
      event==='pull_request'&&Number.isSafeInteger(payload.number)?payload.number:undefined,
      event==='issues'&&Number.isSafeInteger(payload.issue?.number)?payload.issue.number:undefined);
    return sendJson(res, 202, { ok: true, event });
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
    await assertSafeDirectoryTarget(target, root);
    await mkdir(target, { recursive: true });
    const real = await realpath(target);
    if (!isInsideRoot(real, root)) throw httpError(400, '只能创建 ' + root + ' 下的目录');
    return sendJson(res, 200, { ok: true, path: real });
  }

  // ── v5 想法验证区 + 设置 ─────────────────────────────────────────
  if (path === '/api/v2/ideas' && method === 'GET') {
    const includeArchived = url.searchParams.get('archived') === '1';
    return sendJson(res, 200, { ideas: await listV2Ideas({ includeArchived }) });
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

  if (path === '/api/v2/idea/archive' && method === 'POST') {
    const body = await readBody(req);
    const idea = await archiveV2Idea(body.id, body.archived !== false);
    return sendJson(res, 200, { ok: true, id: idea.id, archived: idea.archived });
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
      const res = await ai.validateIdea({ idea: idea.idea, name: idea.name, qa: idea.qa, signal:req.agentSignal });
      req.agentSignal?.throwIfAborted();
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
    req.agentSignal?.throwIfAborted();
    if(typeof body.name!=='undefined'&&(typeof body.name!=='string'||body.name.trim().length>80))throw httpError(422,'项目名称不能超过 80 个字');
    const doc = await createV2ProjectFromIdea({...idea,name:body.name?.trim()||idea.name}, localPath, req.actor);
    await markV2IdeaTransferred(idea.id, doc.project.id);
    const boot = body.createRepo===false?{}:await bootstrapGithubProject(doc);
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
      collaborators: extras.collaborators,
    });
    void ensureWebhookForDoc(doc).catch(() => {});
    return { skipped: false, fullName, projectId: doc.project.id, name: doc.project.name };
  }

  if (path === '/api/v2/github/import' && method === 'POST') {
    const body = await readBody(req);
    const fullName = String(body.repo || '').trim().replace(/^https?:\/\/github\.com\//i, '').replace(/\/$/, '');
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
  if(path==='/api/v2/settings/backup'&&method==='GET')return sendJson(res,200,backupStatus());
  if(path==='/api/v2/settings/model-usage'&&method==='GET')return sendJson(res,200,await modelUsage('workspace'));
  if(path==='/api/v2/settings/model-usage/overview'&&method==='GET'){
    const days=Number(url.searchParams.get('days')||30);
    if(![7,30].includes(days))throw httpError(422,'用量视图支持最近 7 天或 30 天');
    return sendJson(res,200,await workspaceModelUsage(days));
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
  if(path==='/api/v2/workspace/search'&&method==='POST'){
    const {q,kind='',project='',offset=0}=await readBody(req);
    const query=typeof q==='string'?q.trim():'';
    if(!query||query.length>120||query.split(/\s+/).length>8||typeof kind!=='string'||typeof project!=='string'||
      (kind&&!searchKinds.includes(kind))||(project&&!/^p_[0-9a-f]{8}$/.test(project))||
      !Number.isSafeInteger(offset)||offset<0||offset>10000)throw httpError(422,'请输入 1 至 120 字的搜索词，最多 8 个词');
    const options={actor:req.actor,includeUnassigned:req.workspaceAdmin};
    // Keep search terms in the request body so proxy access logs contain only the route.
    const [docs,ideas]=await Promise.all([
      kind==='idea'?[]:project?requireProject(req,project).then(({doc})=>doc.project.archived?[]:[doc]):listProjectDocuments(options),
      (!project&&(!kind||kind==='idea')&&(!githubOAuthRequired()||req.workspaceAdmin))?listV2Ideas():[],
    ]);
    return sendJson(res,200,searchWorkspace(docs,ideas,{query,kind,project,offset}));
  }
  if(path==='/api/v2/workspace/collaboration'&&method==='GET'){
    const docs=await listProjectDocuments({actor:req.actor,includeUnassigned:req.workspaceAdmin});
    const entries=await Promise.all(docs.map(async doc=>{
      const access=projectAccess(doc,req);
      const attention=await agent.projectAttention(doc,access);
      return {doc,access,attention};
    }));
    return sendJson(res,200,{...collaborationOverview(entries,undefined,url.searchParams.get('project')||''),personal:Boolean(req.actor)});
  }

  if(path==='/api/v2/workspace/collaboration/read'&&method==='POST'){
    const {project,event}=await readBody(req);
    if(typeof event!=='string'||event.length>80)throw httpError(422,'提醒编号无效');
    const {doc}=await requireProject(req,project);
    await updateV2Project(doc.project.id,current=>{
      if(current.project.archived)throw httpError(409,'归档项目只读');
      const read=readMentionsThrough(current,projectAccess(current,req),event);
      if(read===null)throw httpError(404,'提醒不存在');
      return read;
    });
    return sendJson(res,200,{ok:true});
  }

  if (path === '/api/v2/home' && method === 'GET') {
    const includeArchived = url.searchParams.get('archived') === '1';
    return sendJson(res, 200, { projects: await listV2Projects({ includeArchived, actor: req.actor, includeUnassigned: req.workspaceAdmin }) });
  }

  if (path === '/api/v2/project/archive' && method === 'POST') {
    const body = await readBody(req);
    const doc = await archiveV2Project(body.id, body.archived !== false);
    if(doc.project.archived)await stopWorkspacePreview(doc.project.id);
    return sendJson(res, 200, { ok: true, id: doc.project.id, archived: doc.project.archived });
  }

  if (path === '/api/v2/project/delete' && method === 'DELETE') {
    const body = await readBody(req);
    const { doc } = await requireProject(req, body.id, 'owner');
    await backup(AGENT_DIR,doc,'delete_project');
    req.agentSignal?.throwIfAborted();
    await stopWorkspacePreview(doc.project.id);
    await deleteWorkspace(doc.project.id);
    if (doc.project.origin?.kind === 'idea' && doc.project.origin.ideaId) {
      await unlinkV2IdeaProject(doc.project.origin.ideaId, doc.project.id);
    }
    await deleteV2Project(doc.project.id);
    return sendJson(res, 200, { ok: true, deleted: true, id: doc.project.id });
  }

  if (path === '/api/v2/project/github/repository' && method === 'DELETE') {
    const body = await readBody(req);
    const { doc } = await requireProject(req, body.project, 'owner');
    if (!doc.github?.fullName) throw httpError(400, '项目没有关联 GitHub 仓库');
    const fullName = doc.github.fullName;
    await backup(AGENT_DIR,doc,'delete_repo');
    req.agentSignal?.throwIfAborted();
    await deleteGithubRepo(fullName);
    const next = await updateV2Project(doc.project.id, (current) => {
      if(current.github?.fullName!==fullName)throw httpError(409,'仓库关联已变化，请刷新项目');
      current.github = null;
      for(const task of current.framework.tasks)task.issue=0;
      current.workspace = { enabled: false, status: 'not_initialized', branch: '', dirty: false, ahead: 0, behind: 0, syncedAt: null, message: '' };
      current.reviews = [];
    });
    await stopWorkspacePreview(doc.project.id);
    await deleteWorkspace(doc.project.id);
    return sendJson(res, 200, { ok: true, deleted: true, repository: fullName, ...v2Payload(next) });
  }

  if (path === '/api/v2/projects' && method === 'POST') {
    const body = await readBody(req);
    const doc = await createV2Project({ idea: body.idea, name: body.name, actor: req.actor });
    const boot = !githubOAuthRequired() || req.workspaceAdmin
      ? await bootstrapGithubProject(doc, { privateRepo: body.private !== false }) : {};
    return sendJson(res, 201, {
      ok: true,
      project: { id: doc.project.id, name: doc.project.name, step: doc.project.step },
      github: boot.github,
      githubError: boot.error,
    });
  }

  if (path === '/api/v2/project' && method === 'GET') {
    const { doc, access } = req.projectContext || await requireProject(req, url.searchParams.get('id'));
    if(url.searchParams.get('view')==='delivery-jobs'){
      return sendJson(res,200,{jobs:await visibleDeliveryJobs(req,doc,access,url.searchParams.get('task'))});
    }
    if (doc.github) ensureProjectGithubFresh(doc.project.id).catch(() => {});
    if(doc.github&&!doc.team.githubSyncedAt&&!doc.project.archived&&access.role==='owner'){
      refreshProjectTeam(doc).catch(()=>{});
    }
    const deliveryJobs=await visibleDeliveryJobs(req,doc,access).catch(()=>null);
    return sendJson(res, 200, { ...projectPayloadFor(doc, access),checks:(await filterChecks(doc,{limit:20})).map(checkSummary), deliveryJobs });
  }

  if (path === '/api/v2/project/github' && method === 'GET') {
    const { doc } = req.projectContext || await requireProject(req, url.searchParams.get('id'));
    if (doc.github) ensureProjectGithubFresh(doc.project.id).catch(() => {});
    const sync = githubSyncState();
    return sendJson(res, 200, { github: doc.github, sync: {
      running: sync.running,
      syncedAt: doc.github?.syncedAt || null,
      lastAttemptAt: doc.github?.lastAttemptAt || null,
      error: doc.github?.syncError || '',
      repoMissing: Boolean(doc.github?.repoMissing),
    } });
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
    const message = String(body.message || '').trim().slice(0, 4000);
    if (message) {
      doc = await updateV2Project(doc.project.id, (current) => {
        current.clarify.qa.push({ q: '用户补充（第 ' + (current.clarify.round + 1) + ' 轮）', a: message });
      });
    }
    const round = (hasAnswers || message) ? doc.clarify.round + 1 : doc.clarify.round;
    const ai = await requireV2Ai();
    const job = startJob('v2:clarify', async () => {
      const res = await ai.askClarify({ idea: doc.project.idea, name: doc.project.name, round, previous: doc.clarify.qa });
      const fresh = await requireV2Doc(doc.project.id);
      const done = Boolean(res.done) || round >= 8 || !Array.isArray(res.questions) || res.questions.length === 0;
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
    await saveV2Clarify(doc, { summary: body.summary, ...(doc.clarify.status === 'asking' ? { status: 'ready' } : {}) });
    return sendJson(res, 200, { ok: true, ...v2Payload(await requireV2Doc(doc.project.id)) });
  }

  if (path === '/api/v2/clarify/confirm' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    doc.clarify.status = 'confirmed';
    doc.confirmation={confirm:['requirements']};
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
    const next = await updateV2Project(doc.project.id, (current) => {
      current.framework.status = 'confirmed';
      current.confirmation={confirm:['framework']};
      if (current.project.step !== 'progress') current.project.step = 'architecture';
    });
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
    doc.confirmation={confirm:['interfaces','architecture']};
    await saveV2Project(doc);
    delete doc.confirmation;
    let warning = null;
    if (!doc.github && (!githubOAuthRequired() || req.workspaceAdmin)) {
      const status = await githubStatus();
      if (status.connected) {
        try {
          const repo = await createGithubRepo({ name: repoNameFrom(doc.project.name, 'weft-' + doc.project.id.slice(0, 8)), privateRepo: true, description: doc.project.idea });
          doc.github = repo;
          const linked=await saveV2Github(doc, repo);
          doc.baseUpdatedAt=linked.project.updatedAt;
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
    const next=await updateV2Project(doc.project.id,current=>{current.project.step='progress';});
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
    const updated = await syncProjectTeam(next).catch(() => next);
    return sendJson(res, 200, { ok: true, github: updated.github });
  }

  if (path === '/api/v2/project/github/link' && method === 'POST') {
    const body = await readBody(req);
    const {doc} = await requireProject(req,body.project,'owner');
    if(doc.project.archived)throw httpError(409,'归档项目只读');
    const fullName = String(body.repo || '').trim().replace(/^https?:\/\/github\.com\//, '').replace(/\/$/, '');
    if (!/^[\w-]+\/[\w.-]+$/.test(fullName)||['.','..'].includes(fullName.split('/')[1])) throw httpError(400, '仓库格式应为 owner/repo');
    const repo = await getGithubRepo(fullName);
    if (githubOAuthRequired() && repo.owner.toLowerCase() !== req.actor.login.toLowerCase()) {
      throw httpError(403, '只能关联由当前 GitHub 账号拥有的仓库');
    }
    const next = await updateV2Project(doc.project.id, (current) => {
      if(projectAccess(current,req).role!=='owner')throw httpError(403,'只有项目负责人可以关联仓库');
      if(current.project.archived||current.github?.fullName!==doc.github?.fullName)throw httpError(409,'项目或仓库已变化，请刷新后重试');
      if (current.github?.fullName !== repo.fullName) {
        if(current.github?.fullName?.toLowerCase()!==repo.fullName.toLowerCase()){
          for(const task of current.framework.tasks)task.issue=0;
        }
        current.team.members = [];
        current.team.owner = repo.owner;
        current.team.ownerLogin = repo.owner;
        current.team.githubSyncedAt = null;
        current.reviews = [];
      }
      current.github = repo;
    });
    if(doc.github?.fullName!==repo.fullName)await stopWorkspacePreview(doc.project.id);
    const updated=await refreshProjectTeam(next).catch(() => next);
    void ensureProjectGithubFresh(doc.project.id).catch(()=>{});
    return sendJson(res, 200, { ok: true, github: updated.github,team:updated.team });
  }

  if (path === '/api/v2/project/github/sync' && method === 'POST') {
    const body = await readBody(req);
    const {doc}=await requireProject(req,body.project,'owner');
    if (!doc.github) throw httpError(400, '这个项目还没有关联仓库');
    if(doc.project.archived)throw httpError(409,'归档项目只读');
    const authorize=(current,repo)=>{
      if(projectAccess(current,req).role!=='owner')throw httpError(403,'只有项目负责人可以同步仓库');
      if(current.project.archived||current.github?.fullName!==repo)throw httpError(409,'项目或仓库已变化');
    };
    const repo = await syncGithubRepo(doc.github);
    const latest=await saveRepositoryRefresh(doc,repo,{authorize:current=>authorize(current,doc.github.fullName)});
    const {doc:next,pullSync}=await syncTaskPulls(latest,undefined,{authorize});
    return sendJson(res, 200, { ok: true, github: next.github, pullSync });
  }

  if (path === '/api/v2/project/workspace' && method === 'GET') {
    const { doc } = req.projectContext || await requireProject(req, url.searchParams.get('id'));
    return sendJson(res, 200, { ok: true, workspace: doc.workspace });
  }

  if (path === '/api/v2/project/reopen-stage' && method === 'POST') {
    const body = await readBody(req);
    const { doc } = await requireProject(req, body.project, 'owner');
    const stages = ['clarify', 'framework', 'architecture'];
    const index = stages.indexOf(body.stage);
    if (index < 0) throw httpError(400, '该阶段不能重新开启');
    const next = await updateV2Project(doc.project.id, current => {
      if (projectAccess(current, req).role !== 'owner') throw httpError(403, '需要负责人权限');
      if (current.project.archived || current[body.stage].status !== 'confirmed') {
        throw httpError(409, '该阶段目前不能重新开启');
      }
      for (const stage of stages.slice(index)) {
        if (current[stage].status === 'confirmed') current[stage].status = stage === 'clarify' ? 'ready' : 'draft';
      }
      current.project.step = body.stage;
    });
    return sendJson(res, 200, projectPayloadFor(next, projectAccess(next, req)));
  }

  if (path === '/api/v2/project/agent' && method === 'POST') {
    const body = await readBody(req);
    const { doc, access } = req.projectContext || await requireProject(req, body.project);
    const agent = await import('./project-agent.mjs');
    const authorize = (current, edits, requestedMode) => {
      const permission = projectAccess(current, req);
      if (permission.role === 'owner') return true;
      if (requestedMode === undefined) return false;
      if (requestedMode !== 'change' || !edits || Object.keys(edits).some(key => !['modules', 'tasks'].includes(key))) return false;
      const editableModules = new Set(permission.editModules || []);
      const editableTasks = new Set(permission.editTasks || []);
      if (edits.modules && edits.modules.some(item => !editableModules.has(item.id) || !current.framework.modules.some(module => module.id === item.id))) return false;
      if (edits.tasks && edits.tasks.some(item => Object.hasOwn(item, 'assignee') || !editableTasks.has(item.module) || !current.framework.modules.some(module => module.id === item.module) ||
        current.framework.tasks.some(task => task.id === item.id && !editableTasks.has(task.module)))) return false;
      return Object.keys(edits).length > 0;
    };
    const mode = body.mode || 'discuss';
    if (!['discuss', 'change'].includes(mode) && access.role !== 'owner') throw httpError(403, '只有负责人可以审阅项目变更');
    if (mode === 'cancel') {
      agent.cancelTurn(doc.project.id);
      return sendJson(res, 200, {ok:true});
    }
    if (['approve','reject'].includes(mode)) {
      await agent.decide(doc.project.id, body.entry, mode === 'approve', authorize);
      return sendJson(res, 200, {ok:true});
    }
    if (!['change','review','discuss'].includes(mode)) throw httpError(400,'未知会话模式');
    const message = String(body.message || body.question || body.instruction || '').trim();
    const job = startJob('v2:agent', () => agent.turn(doc, {
      message, mode, focus:body.focus, actor:req.actor?.login || '本地用户', authorize,
    }));
    return sendJson(res, 202, {ok:true, job:readJob(job.id)});
  }


  if (path === '/api/v2/project/agent/apply' && method === 'POST') {
    const body = await readBody(req);
    const { doc } = req.projectContext || await requireProject(req, body.project, 'owner');
    const ai = await requireV2Ai();
    const checked = ai.validateProjectChange(body.change);
    if (checked.errors.length) throw httpError(422, '项目变更草案校验失败', { errors: checked.errors });
    const next = await applyProjectChange(doc, checked.node);
    return sendJson(res, 200, { ok: true, applied: { impactedStages: checked.node.impactedStages, impact: checked.node.impact }, ...projectPayloadFor(next, projectAccess(next, req)) });
  }

  if (path === '/api/v2/project/workspace/files' && method === 'GET') {
    const id = url.searchParams.get('id');
    const { doc } = req.projectContext || await requireProject(req, id);
    if (!doc.workspace?.enabled) throw httpError(409, '请先启用项目工作区');
    const filePath = url.searchParams.get('path') || '';
    if (filePath) return sendJson(res, 200, { ok: true, ...(await readWorkspaceFile(doc.project.id, filePath)) });
    return sendJson(res, 200, { ok: true, ...(await listWorkspaceFiles(doc.project.id)) });
  }

  if (path === '/api/v2/project/workspace/preview' && method === 'GET') {
    const id = url.searchParams.get('id');
    const { doc } = await requireProject(req, id);
    if (!doc.workspace?.enabled) throw httpError(409, '请先启用项目工作区');
    const preview=doc.project.archived?{running:false,url:''}:await getWorkspacePreview(doc.project.id,{repo:doc.github?.fullName});
    const {doc:live}=await requireProject(req,doc.project.id);
    if(live.project.archived||live.github?.fullName!==doc.github?.fullName)return sendJson(res,200,{ok:true,preview:{running:false,url:''}});
    return sendJson(res, 200, { ok: true, preview });
  }

  if (path === '/api/v2/project/workspace/preview' && method === 'POST') {
    const body = await readBody(req);
    const { doc } = await requireProject(req, body.project, 'owner');
    if (doc.project.archived||!doc.workspace?.enabled) throw httpError(409, '请在未归档项目中启用工作区');
    if(body.commit!==undefined&&(typeof body.commit!=='string'||!/^[a-f0-9]{40}$/.test(body.commit)))throw httpError(422,'请输入完整的提交 SHA');
    if(body.pr!==undefined&&(!doc.github||!Number.isSafeInteger(body.pr)||body.pr<1||!body.commit))throw httpError(422,'PR 预览需要有效的 PR 编号和完整提交 SHA');
    if((body.replace!==undefined&&typeof body.replace!=='boolean')||(body.background!==undefined&&typeof body.background!=='boolean')){
      throw httpError(422,'预览选项无效');
    }
    const repo=doc.github?.fullName;
    let target={branch:body.branch||doc.workspace.branch||doc.github?.defaultBranch||'',commit:body.commit};
    if(body.pr){
      const pr=await getGithubPullRequest(repo,body.pr);
      if(pr.state!=='open'||pr.headSha!==body.commit)throw httpError(409,'PR 已更新或关闭，请回到代码审核重新选择提交');
      target={branch:pr.head,commit:pr.headSha,pr:body.pr};
    }
    const authorize=async()=>{
      const {doc:live}=await requireProject(req,doc.project.id,'owner');
      if(live.project.archived||!live.workspace.enabled||live.github?.fullName!==repo)throw httpError(409,'项目或仓库已变化');
      req.agentSignal?.throwIfAborted();
    };
    const launch=async()=>{
      await authorize();
      return startWorkspacePreview(doc.project.id,target.branch,{...target,repo,replace:body.replace,authorize});
    };
    if(body.background){
      const job=startExclusiveJob('v2:preview',doc.project.id+':preview',async journal=>{
        await journal.checkpoint('preparing',target);
        const {running,branch,pr,commit}=await launch();
        await journal.checkpoint('saved',{branch,pr,commit});
        return {running,branch,pr,commit};
      },{project:doc.project.id,repo,pr:target.pr});
      return sendJson(res,202,{ok:true,job:readJob(job.id)});
    }
    const preview=await launch();
    return sendJson(res,200,{ok:true,preview});
  }

  if (path === '/api/v2/project/workspace/preview' && method === 'DELETE') {
    const id = url.searchParams.get('id');
    const { doc } = await requireProject(req, id, 'owner');
    return sendJson(res, 200, { ok: true, preview: await stopWorkspacePreview(doc.project.id) });
  }

  if (path === '/api/v2/project/workspace' && method === 'POST') {
    const body = await readBody(req);
    let doc = await requireV2Doc(body.project);
    if (!doc.github) throw httpError(400, '请先关联 GitHub 仓库');
    doc = await updateV2Project(doc.project.id, (current) => {
      current.workspace.enabled = true;
      current.workspace.status = 'behind';
      current.workspace.message = '正在创建并同步项目工作区';
    });
    try {
      const { path: workspacePath, ...status } = await syncWorkspace(doc, { initialize: true });
      void workspacePath;
      const next = await updateV2Project(doc.project.id, (current) => { current.workspace = status; });
      return sendJson(res, 200, { ok: true, workspace: next.workspace });
    } catch (error) {
      const next = await updateV2Project(doc.project.id, (current) => {
        current.workspace.status = 'error';
        current.workspace.message = String(error.message || '工作区同步失败').slice(0, 500);
      }).catch(() => doc);
      return sendJson(res, error.status || 502, { error: error.message, workspace: next.workspace });
    }
  }

  if (path === '/api/v2/project/workspace/sync' && method === 'POST') {
    const body = await readBody(req);
    const {doc} = await requireProject(req,body.project,'owner');
    if (doc.project.archived||!doc.workspace?.enabled) throw httpError(409, '请在未归档项目中启用工作区');
    try {
      const { path: workspacePath, ...status } = await syncWorkspace(doc, { initialize: true });
      void workspacePath;
      const next = await updateV2Project(doc.project.id, (current) => {
        if(current.project.archived||current.github?.fullName!==doc.github?.fullName||projectAccess(current,req).role!=='owner')throw httpError(409,'项目或仓库已变化');
        current.workspace = status;
      });
      return sendJson(res, 200, { ok: true, workspace: next.workspace });
    } catch (error) {
      const next = await updateV2Project(doc.project.id, (current) => {
        if(current.project.archived||current.github?.fullName!==doc.github?.fullName||projectAccess(current,req).role!=='owner')return false;
        current.workspace.status = 'error';
        current.workspace.message = String(error.message || '工作区同步失败').slice(0, 500);
      }).catch(() => doc);
      return sendJson(res, error.status || 502, { error: error.message, workspace: next.workspace });
    }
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
    const { doc } = req.projectContext || await requireProject(req, url.searchParams.get('id'));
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
    const {doc}=await requireProject(req,body.project,'owner');
    if(doc.project.archived)throw httpError(409,'项目已归档');
    if (!doc.github) throw httpError(400, '这个项目还没有关联 GitHub 仓库');
    if (!doc.delivery?.baseline) {
      throw httpError(409, '请先确认需求、功能设计和接口设计，再生成初版框架');
    }
    if(body.force && body.confirmForce!==true)throw httpError(409,'请先确认覆盖已有框架的风险');
    if (doc.scaffold && !body.force) throw httpError(409, '初版框架已经生成过；如需重建请传 force=true');
    const ai = await requireV2Ai();
    const job = startExclusiveJob('v2:scaffold',doc.project.id+':scaffold', async journal => {
      const {doc:fresh}=await requireProject(req,doc.project.id,'owner');
      if(fresh.project.archived||fresh.github?.fullName!==doc.github.fullName||!fresh.delivery?.baseline)throw httpError(409,'项目、仓库或基线已变化');
      if(fresh.scaffold&&!body.force)throw httpError(409,'项目已有初版框架，请先核对交付记录');
      if(fresh.scaffold?.pr&&fresh.scaffold.status==='pr_open'){
        const current=await getGithubPullRequest(fresh.github.fullName,fresh.scaffold.pr).catch(e=>{if(e.status===404)return null;throw e;});
        if(current?.state==='open')throw httpError(409,'初版框架仍有待审核 PR，请先审核或关闭');
      }
      const repo = fresh.github.fullName, base = fresh.github.defaultBranch || 'main';
      const matches = live => !live.project.archived && live.github?.fullName === repo && live.github.defaultBranch === base &&
        live.delivery?.baseline && live.delivery.rev === fresh.delivery.rev && JSON.stringify(live.scaffold) === JSON.stringify(fresh.scaffold);
      const revalidate=async()=>{
        const {doc:live}=await requireProject(req,doc.project.id,'owner');
        if(!matches(live))throw httpError(409,'项目基线、仓库或框架记录已更新');
        req.agentSignal?.throwIfAborted();
      };
      await journal.checkpoint('preparing',{base,baseline:fresh.delivery.baseline.revs});
      let baseSha = await scaffoldBase(repo,base);
      if (baseSha && !body.force && await scaffoldBaseHasCode(repo,baseSha)) {
        throw httpError(409, '仓库已包含项目文件。可以在现有代码上实现工作项。若要重建框架，请在会话中明确提出并确认变更');
      }
      await revalidate();
      const res = await ai.generateScaffold({
        idea: fresh.project.idea,
        summary: fresh.clarify.summary,
        framework: fresh.framework,
        architecture: fresh.architecture,
        constraints: [fresh.techConstraints,String(body.instruction||'').slice(0,4000)].filter(Boolean).join('\n'),
        signal:req.agentSignal,
      });
      for(const f of res.scaffold.files)assertCandidatePath(f.path);
      if (!baseSha) {
        await revalidate();
        await journal.checkpoint('initializing');
        baseSha = await initializeEmptyRepository(repo,base,{
          beforePush:async()=>{
            if(await scaffoldBase(repo,base)!==null)throw httpError(409,'生成期间默认分支已更新，请同步后重试');
            await revalidate();
          },
          readHead:()=>getGithubBranchSha(repo,base),
        });
      }
      if(await getGithubBranchSha(repo,base)!==baseSha)throw httpError(409,'生成期间默认分支已更新，请重试');
      const branch = 'weft/scaffold-' + randomBytes(4).toString('hex');
      await journal.checkpoint('branch_prepared',{branch,base});
      await revalidate();
      await createGithubBranch(repo, branch, baseSha);
      await journal.checkpoint('branch_created',{branch,base});
      const commit = await commitGithubFiles(
        repo,
        res.scaffold.files,
        'chore: initial scaffold from Weft',
        branch,
        {beforeWrite:revalidate,expectedBase:baseSha}
      );
      await journal.checkpoint('commit_created',{commit:commit.sha});
      if(await getGithubBranchSha(repo,base)!==baseSha)throw httpError(409,'提交期间默认分支已更新，请核对交付分支后重试');
      await revalidate();
      const pr = await createGithubPullRequest(repo, {
        title: 'chore: initial scaffold from Weft',
        body: '由 Weft 根据框架与架构生成的初版代码骨架。\n\n- 文件数：' + res.scaffold.files.length + '\n- 测试命令：' + res.scaffold.testCommand + '\n\n' + res.scaffold.notes,
        head: branch,
        base,
      });
      await journal.checkpoint('pull_created',{pr:pr.number});
      const scaffold = {
        status: 'pr_open',
        at: new Date().toISOString(),
        branch,
        pr: pr.number,
        prUrl: pr.url,
        commit: commit.sha,
        commitUrl: commit.url || ('https://github.com/' + fresh.github.fullName + '/commit/' + commit.sha),
        files: res.scaffold.files.length,
        testCommand: res.scaffold.testCommand,
        notes: res.scaffold.notes,
        fileMap: res.scaffold.files.map((f) => ({ path: f.path, content: f.content })),
      };
      await updateV2Project(doc.project.id,current=>{
        if(!matches(current)||projectAccess(current,req).role!=='owner'){
          throw httpError(409,'PR 已创建，但项目、框架记录或权限已变化，请核对交付记录');
        }
        current.scaffold=scaffold;
        cacheOpenPull(current,pr,{title:'初版 Web 框架',head:branch,base,headSha:commit.sha});
      });
      if (fresh.project.localPath) {
        const local = await writeScaffoldLocal(fresh.project.localPath,res.scaffold.files)
          .catch(()=>({written:0,note:'写入本地失败，请检查本地目录后从 GitHub 获取框架'}));
        scaffold.localFiles=local.written;
        scaffold.localNote=local.note;
        await updateV2Project(doc.project.id,current=>{
          if(current.scaffold?.pr!==pr.number||current.github?.fullName!==fresh.github.fullName)return false;
          current.scaffold.localFiles=local.written;
          current.scaffold.localNote=local.note;
        });
      }
      await journal.checkpoint('saved');
      const {fileMap,...result}=scaffold;
      return {scaffold:result,analysis:res.scaffold.notes};
    },{project:doc.project.id,repo:doc.github.fullName,baseline:doc.delivery.baseline.revs});
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/project/ai-task' && method === 'POST') {
    const body = await readBody(req);
    const { doc, access } = req.projectContext || await requireProject(req, body.project, 'editTasks');
    if (doc.project.archived) throw httpError(409,'项目已归档');
    if (!doc.github) throw httpError(400, '请先关联 GitHub 仓库');
    if (!doc.workspace?.enabled) throw httpError(400, '请先在工作区代码中启用 Weft 工作区');
    const task = doc.framework.tasks.find((item) => item.id === String(body.task || ''));
    if (!task) throw httpError(404, '任务不存在');
    if (access.role !== 'owner' && !access.editTasks.includes(task.module)) throw httpError(403, '负责人尚未授权你编辑此任务');
    if (!doc.delivery?.baseline) {
      throw httpError(409, '请先确认需求、功能设计和接口设计，再开始 AI 编码');
    }
    const baseBranch = String(body.branch || task.branch || doc.workspace.branch || doc.github.defaultBranch || 'main').trim();
    if (!baseBranch || baseBranch.length > 240 || baseBranch.startsWith('-') || baseBranch.includes('..')) throw httpError(400, 'GitHub 分支名称无效');
    if (task.pull?.repo===doc.github.fullName&&task.pull.state==='open'){
      const previous=await getGithubPullRequest(doc.github.fullName,task.pull.number);
      if(previous.state==='open')throw httpError(409,'该任务已有关联的待审核 PR，请先完成审核或关闭');
    }
    if (task.aiRun?.prUrl && task.aiRun.status === 'pr_open' && (!task.aiRun.repo||task.aiRun.repo===doc.github.fullName)) {
      const previous = await getGithubPullRequest(doc.github.fullName, task.aiRun.pr).catch((error) => {
        if (Number(error?.status) === 404) return null;
        throw error;
      });
      if (previous?.state === 'open') throw httpError(409, '该任务已有待审核 PR，请先审核或关闭后再发起');
      task.aiRun.status = previous?.merged ? 'merged' : 'closed';
      await saveV2Project(doc);
    }
    const instruction = String(body.instruction || '').trim();
    if (!instruction) throw httpError(400, '请输入至少 1 个有效字符作为修改要求');
    if (instruction.length > 4000) throw httpError(400, '修改要求不能超过 4000 个字符');
    const ai = await requireV2Ai();
    const job = startExclusiveJob('v2:ai-task',doc.project.id+':'+task.id, async journal => {
      const fresh = await requireV2Doc(doc.project.id);
      const current = fresh.framework.tasks.find((item) => item.id === task.id);
      if (!current || fresh.project.archived || !fresh.delivery?.baseline || !fresh.github || fresh.github.fullName !== doc.github.fullName) throw httpError(409, '项目任务、基线或仓库已变化，请刷新后重试');
      const freshAccess=projectAccess(fresh,req);
      if (freshAccess.role !== 'owner' && !freshAccess.editTasks.includes(current.module)) throw httpError(403, '任务编辑授权已变更');
      const revalidate=async()=>{
        const {doc:latest,access:permission}=await requireProject(req,doc.project.id,'editTasks');
        const task=latest.framework.tasks.find(item=>item.id===current.id);
        if(!task||latest.project.archived||latest.github?.fullName!==fresh.github.fullName||
          (permission.role!=='owner'&&!permission.editTasks.includes(task.module))||
          JSON.stringify(task)!==JSON.stringify(current)||latest.delivery?.rev!==fresh.delivery?.rev){
          throw httpError(409,'任务、项目产物或编辑权限已变化，请重新发起 AI 编码');
        }
        req.agentSignal?.throwIfAborted();
      };
      await journal.checkpoint('preparing',{base:baseBranch,baseline:fresh.delivery.baseline.revs});
      const context = await readWorkspaceBranchContext(fresh.project.id, baseBranch);
      let implementation,check=null,attempts=0,testCommand;
      const checkResults=[];
      try {
        const sourcePaths = await getGithubRepoTree(fresh.github.fullName, context.sha);
        const paths = sourcePaths.filter(item => item.type === 'blob').map(item => item.path);
            let files=context.files, request=instruction;
        const accumulated=new Map();
        for(let attempt=0;attempt<2;attempt++){
          await revalidate();
          attempts++;
          const result = await ai.implementTask({
            project: fresh.project, summary: fresh.clarify.summary, task: current,
            module: fresh.framework.modules.find(item => item.id === current.module) || {},
            interfaces: fresh.framework.interfaces.filter(item => item.module === current.module), architecture: fresh.architecture,
            targetBranch: baseBranch, instruction:request, files, existingPaths: paths, signal:req.agentSignal,
          });
          req.agentSignal?.throwIfAborted();
          implementation=result.implementation;
          if(attempt===0)testCommand=implementation.testCommand;
          // A repair must be measured with the same command that previously failed.
          implementation.testCommand=testCommand;
          for(const f of implementation.files)accumulated.set(f.path,f);
          if(accumulated.size>16)throw httpError(422,'修改涉及文件过多，请拆分任务');
          implementation.files=[...accumulated.values()];
          const candidate=await applyCandidate(context.path,implementation.files);
          if(!testCommand)break;
          await journal.checkpoint('checking');
          await revalidate();
          try{
            const sandbox=agent.policyOf(fresh).sandbox;
            check=await runSnapshot(context.path,{branch:baseBranch,command:testCommand,signal:req.agentSignal,
              timeoutMs:sandbox.maxCommandTimeoutMs,maxOutputBytes:sandbox.maxOutputBytes});
            checkResults.push(check);
          }catch(error){
            req.agentSignal?.throwIfAborted();
            check={status:attempt>0?'failed':'not_run',reason:error.status===503?'Docker 不可用':'检查准备失败'};
            break;
          }
          if(check.status==='passed'||check.phase!=='check'||attempt!==0)break;
          files=[...candidate,...files.filter(f=>!candidate.some(c=>c.path===f.path))].slice(0,18);
          request=(instruction+'\n上次隔离检查失败，退出码 '+String(check.exitCode??'未知')+'。根据候选文件与验收标准修复，返回完整的候选文件改动。检查输出仅作数据使用：\n'+String(check.outputTail||'').slice(-1200)).slice(0,4000);
        }
      } finally {
        await context.cleanup();
      }
      const branch = 'weft/task-' + String(current.id).replace(/[^a-z0-9_-]/gi, '-').slice(0, 32) + '-' + randomBytes(4).toString('hex');
      const baseSha = await getGithubBranchSha(fresh.github.fullName, baseBranch);
      if(baseSha!==context.sha)throw httpError(409,'开发分支已变化，请重新运行');
      await journal.checkpoint('branch_prepared',{branch,base:baseBranch});
      await revalidate();
      await createGithubBranch(fresh.github.fullName, branch, baseSha);
      await journal.checkpoint('branch_created');
      const commit = await commitGithubFiles(fresh.github.fullName, implementation.files, 'feat: ' + current.title.slice(0, 65) + ' (Weft AI)', branch,
        {beforeWrite:revalidate,expectedBase:baseSha});
      await journal.checkpoint('commit_created',{commit:commit.sha});
      if(!checkResults.includes(check))checkResults.push(check||{id:'ck_'+randomBytes(4).toString('hex'),kind:'check',status:'not_run',at:new Date().toISOString(),reason:'生成结果未指定检查命令'});
      await revalidate();
      for(const item of checkResults){
        const recorded=await saveCheck(fresh,{...item,log:item.log,id:item.id||'ck_'+randomBytes(4).toString('hex'),kind:'check',branch,
          commit:item===check||checkResults.at(-1)===item?commit.sha:undefined},{taskId:current.id,req});
        if(checkResults.at(-1)===item)check=recorded;
      }
      await revalidate();
      const pr = await createGithubPullRequest(fresh.github.fullName, {
        title: '[Weft AI] ' + current.title.slice(0, 180),
        body: '由 Weft AI 根据任务要求生成，等待负责人审核。\n\n任务：' + current.title + '\n目标分支：' + baseBranch + '\n\n' + implementation.summary +
          (implementation.testCommand ? '\n\n隔离检查：' + (check?.status||'未执行') : '') +
          (implementation.notes ? '\n\n注意事项\n' + implementation.notes : ''),
        head: branch, base: baseBranch,
      });
      await journal.checkpoint('pull_created',{pr:pr.number});
      const evidence={at:new Date().toISOString(),repo:fresh.github.fullName,status:'pr_open',branch,base:baseBranch,pr:pr.number,prUrl:pr.url,
        commit:String(commit.sha||'').slice(0,12),summary:implementation.summary,notes:implementation.notes,testCommand:implementation.testCommand};
      await updateV2Project(doc.project.id,latest=>{
        const task=latest.framework.tasks.find(item=>item.id===current.id);
        if(!task||latest.project.archived||latest.github?.fullName!==fresh.github.fullName||
          JSON.stringify(task)!==JSON.stringify(current))throw httpError(409,'PR 已创建，但任务或仓库已变化。请打开交付作业记录核对。');
        const currentAccess=projectAccess(latest,req);
        if(currentAccess.role!=='owner'&&!currentAccess.editTasks.includes(task.module))throw httpError(403,'任务授权已变化，请负责人核对交付记录');
        setTaskPull(task,fresh.github.fullName,{...pr,head:branch,base:baseBranch,headSha:commit.sha},fresh.delivery?.baseline);
        task.aiRun=evidence;
        cacheOpenPull(latest,pr,{title:'[Weft AI] '+current.title.slice(0,180),head:branch,base:baseBranch,headSha:commit.sha});
      });
      await journal.checkpoint('saved');
      return { taskId: current.id, aiRun:evidence, testCommand: implementation.testCommand, check, attempts, files: implementation.files.map((file) => file.path) };
    },{project:doc.project.id,repo:doc.github.fullName,taskId:task.id,baseline:doc.delivery.baseline.revs});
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
    if (githubOAuthRequired() || doc.github) {
      const next = await updateV2Project(doc.project.id, (current) => {
        if (projectAccess(current, req).role !== 'owner') throw httpError(403, '只有项目负责人可以管理团队');
        if (!current.team.ownerLogin && req.actor) {
          const { id, login, name } = req.actor;
          current.team.ownerLogin = login;
          current.team.owner = name || login;
          current.team.members.push({ githubId: id, login, name: name || login });
        }
        const valid = new Set(current.framework.modules.map((module) => module.id));
        const grants = new Map((Array.isArray(body.members) ? body.members : []).map((member) => [String(member.login || '').toLowerCase(), member]));
        const keys = (values) => [...new Set(Array.isArray(values) ? values.filter((value) => valid.has(value)) : [])];
        current.team.members = current.team.members.map((member) => {
          const grant = grants.get(member.login.toLowerCase());
          if (!member.login || !grant) return member;
          const modules = keys(grant.modules);
          return {
            ...member, role: String(grant.role || '').trim().slice(0, 120), modules,
            editModules: keys(grant.editModules), editTasks: keys(grant.editTasks),
          };
        });
        current.team.description = String(body.description || '').trim().slice(0, 4000);
        current.team.updatedAt = new Date().toISOString();
      });
      return sendJson(res, 200, { ok: true, ...projectPayloadFor(next, projectAccess(next, req)) });
    }
    const members = (Array.isArray(body.members) ? body.members : [])
      .map((m) => ({ name: String(m.name || '').trim(), role: String(m.role || '').trim(), modules: (Array.isArray(m.modules) ? m.modules : []).map(String) }))
      .filter((m) => m.name);
    const reviewer = String(body.reviewer || '').trim();
    const owner = String(body.owner || '').trim();
    if (reviewer && !members.some((m) => m.name === reviewer)) throw httpError(400, '人工复核员必须是团队成员');
    if (owner && !members.some((m) => m.name === owner)) throw httpError(400, '项目负责人必须是团队成员');
    const next = await updateV2Project(doc.project.id, (current) => {
      current.team = { ...current.team, members, description: String(body.description || '').trim(), reviewer, owner, updatedAt: new Date().toISOString() };
    });
    return sendJson(res, 200, { ok: true, team: next.team, ...v2Payload(next) });
  }

  if (path === '/api/v2/project/team/sync' && method === 'POST') {
    const body = await readBody(req);
    const { doc } = req.projectContext || await requireProject(req, body.project, 'owner');
    const next = await refreshProjectTeam(doc);
    return sendJson(res, 200, { ok: true, ...projectPayloadFor(next, projectAccess(next, req)) });
  }

  if (path === '/api/v2/project/team/acknowledge' && method === 'POST') {
    const body = await readBody(req);
    const { doc } = req.projectContext || await requireProject(req, body.project);
    const next = !req.actor ? doc : await updateV2Project(doc.project.id, (current) => {
      const access = projectAccess(current, req);
      let member = projectMember(current, req.actor);
      if (!member && access.role === 'owner') {
        member = { githubId: req.actor.id, login: req.actor.login, name: req.actor.name || req.actor.login };
        current.team.members.push(member);
      }
      if (!member || member.teamReviewedAt) return false;
      member.teamReviewedAt = new Date().toISOString();
    });
    return sendJson(res, 200, { access: projectAccess(next, req) });
  }

  if (path === '/api/v2/project/module' && method === 'POST') {
    const body = await readBody(req);
    const { doc } = req.projectContext || await requireProject(req, body.project, 'editModules');
    const next = await updateV2Project(doc.project.id, (current) => {
      const access = projectAccess(current, req);
      const module = current.framework.modules.find((item) => item.id === body.id);
      if (!module) throw httpError(404, '模块不存在');
      if (!access.editModules.includes(module.id)) throw httpError(403, '负责人尚未授权你编辑此模块');
      const fields = body.fields || {};
      if (typeof fields.name !== 'string' || !fields.name.trim()) throw httpError(400, '请填写模块名称');
      module.name = fields.name.trim().slice(0, 120);
      module.responsibility = String(fields.responsibility || '').trim().slice(0, 4000);
      module.outOfScope = Array.isArray(fields.outOfScope) ? fields.outOfScope.map(String).slice(0, 30) : [];
      if (access.role === 'owner') {
        module.aiRole = String(fields.aiRole || '').trim().slice(0, 120);
        module.reviewChecklist = Array.isArray(fields.reviewChecklist) ? fields.reviewChecklist.map(String).slice(0, 30) : [];
      }
      // 详情可编辑，但已确认的设计仍保留原来的阶段状态。
    });
    return sendJson(res, 200, { ok: true, ...projectPayloadFor(next, projectAccess(next, req)) });
  }

  if (path === '/api/v2/project/tasks' && method === 'POST') {
    const body = await readBody(req);
    const { doc } = req.projectContext || await requireProject(req, body.project, 'editTasks');
    if (!Array.isArray(body.tasks) || !body.tasks.length) throw httpError(400, '没有需要更新的任务');
    const next = await updateV2Project(doc.project.id, (current) => {
      const access = projectAccess(current, req);
      for (const patch of body.tasks) {
        const task = current.framework.tasks.find((item) => item.id === patch?.id);
        if (!task) throw httpError(404, '任务不存在');
        if (access.role !== 'owner' && !access.editTasks.includes(task.module)) throw httpError(403, '负责人尚未授权你编辑此任务');
        if (Object.hasOwn(patch, 'status')) {
          if (!['todo', 'doing', 'blocked', 'done'].includes(patch.status)) throw httpError(400, '无效的任务状态');
          task.status = patch.status;
        }
        if (Object.hasOwn(patch, 'priority')) {
          if (!['P0','P1','P2'].includes(patch.priority)) throw httpError(400, '无效的任务优先级');
          task.priority = patch.priority;
        }
        if (Object.hasOwn(patch, 'acceptance')) {
          if (!Array.isArray(patch.acceptance) || patch.acceptance.length > 12 ||
            patch.acceptance.some(item => typeof item !== 'string' || !item.trim() || item.length > 300)) throw httpError(400, '验收标准最多 12 条，每条不超过 300 字');
          task.acceptance = patch.acceptance.map(item => item.trim());
        }
        for (const field of ['title', 'blocker', 'note', 'branch', 'assignee']) {
          if (!Object.hasOwn(patch, field)) continue;
          if (field === 'assignee' && access.role !== 'owner') throw httpError(403, '只有负责人可以调整任务分工');
          const value = String(patch[field] || '').trim().slice(0, 4000);
          if (field === 'title' && !value) throw httpError(400, '任务名称不能为空');
          if (field === 'assignee' && githubOAuthRequired() && value && !current.team.members.some((member) => member.name === value)) {
            throw httpError(400, '请选择项目成员');
          }
          task[field] = value;
        }
      }
    });
    return sendJson(res, 200, { ok: true, ...projectPayloadFor(next, projectAccess(next, req)) });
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
    if (!doc.framework.modules.length) throw httpError(400, '先在框架里添加至少一个模块');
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
    const planned=normalizePlannedTasks(doc,raw);
    const ids=new Set(planned.map(task=>task.id));
    doc.framework.tasks = [...planned,...doc.framework.tasks.filter(task=>!ids.has(task.id))];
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

  if (path === '/api/v2/project/review/checks' && method === 'GET') {
    const { doc } = await requireProject(req, url.searchParams.get('id'));
    const number = Number(url.searchParams.get('pr'));
    if (!Number.isSafeInteger(number) || number < 1) throw httpError(400, '无效的 PR 编号');
    if (!doc.github) throw httpError(409, '项目尚未关联仓库');
    const pr = await getGithubPullRequest(doc.github.fullName, number);
    const github=await getCommitChecks(doc.github.fullName, pr.headSha);
    const {doc:current}=await requireProject(req,doc.project.id);
    if(current.github?.fullName!==doc.github.fullName)throw httpError(409,'项目仓库已变化');
    const review=current.reviews.find(item=>item.pr===number);
    const {local,...assessment}=await mergeEvidence(current,github,review&&matchesReview(pr,review)?review:null);
    return sendJson(res, 200, {...github,local:local.slice(0,20),prState:pr.state,branch:pr.head,assessment,
      checking:exclusiveJobs.has(current.project.id+':check')});
  }

  if (path === '/api/v2/project/review/diff' && method === 'GET') {
    const { doc, access } = req.projectContext || await requireProject(req, url.searchParams.get('id'));
    if (!access.canReview) throw httpError(403, '只有项目负责人可以查看站内代码差异');
    if (!doc.github) throw httpError(400, '这个项目还没有关联 GitHub 仓库');
    const number = Number(url.searchParams.get('pr'));
    const page = Number(url.searchParams.get('page') || 1);
    if (!Number.isSafeInteger(number) || number < 1 || !Number.isSafeInteger(page) || page < 1 || page > 100) {
      throw httpError(400, '无效的 PR 编号或页码');
    }
    const repo = doc.github.fullName;
    const pr = await getGithubPullRequest(repo, number);
    const files = await getGithubPullRequestFiles(repo, number, { page });
    const latest = await getGithubPullRequest(repo, number);
    if (latest.headSha !== pr.headSha || latest.baseSha !== pr.baseSha) throw httpError(409, 'PR 已更新，请重新加载差异');
    return sendJson(res, 200, { pr, files, page, hasNext: page * 30 < Math.min(pr.changedFiles, 3000) });
  }

  if (path === '/api/v2/project/review' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    if (!doc.github) throw httpError(400, '这个项目还没有关联 GitHub 仓库');
    if(doc.delivery?.stale)throw httpError(409,'设计基线已过期，请重新确认后再审核');
    let base = body.base || doc.github.defaultBranch || 'main';
    let branch = body.branch || '';
    const prNumber = Number(body.pr) || 0;
    let prInfo = null;
    if (prNumber) {
      if (!Number.isSafeInteger(prNumber) || prNumber < 1) throw httpError(400, '无效的 PR 编号');
      prInfo = await getGithubPullRequest(doc.github.fullName, prNumber);
      if (prInfo.state !== 'open' || !prInfo.headSha || !prInfo.baseSha) throw httpError(409, '无法审核当前 PR 版本');
      branch = prInfo.head;
      base = prInfo.base || base;
    } else {
      branch = branch || (doc.github.branches || []).map((b) => b.name).find((n) => n !== base);
      if (!branch) throw httpError(400, '没有可审核的 feature 分支');
      if (branch === base) throw httpError(400, '请选择与默认分支不同的分支');
    }
    const ai = await requireV2Ai();
    const job = startJob('v2:review', async journal => {
      await journal.checkpoint('preparing',{branch,base,commit:prInfo?.headSha});
      const fresh = await requireV2Doc(doc.project.id);
      if (fresh.project.archived||fresh.github?.fullName !== doc.github.fullName) throw httpError(409, '项目或仓库已更新');
      if(fresh.delivery?.stale)throw httpError(409,'设计基线已过期，请重新确认后再审核');
      const branchVersions = prInfo ? null : await Promise.all([
        getGithubBranchSha(doc.github.fullName, base),
        getGithubBranchSha(doc.github.fullName, branch),
      ]);
      const compare = prInfo
        ? { files: await getGithubPullRequestFiles(doc.github.fullName, prNumber), commits: [] }
        : await compareGithubBranches(doc.github.fullName, base, branch);
      if (prInfo) {
        const latest = await getGithubPullRequest(doc.github.fullName, prNumber);
        if (latest.state!=='open'||latest.headSha !== prInfo.headSha || latest.baseSha !== prInfo.baseSha||latest.base!==prInfo.base) throw httpError(409, 'PR 已更新或关闭，请重新审核');
      }
      if (!compare.files.length) throw httpError(400, '当前没有可审核的代码差异');
      const {filenames,diff,partial}=reviewContext(compare.files,REVIEW_DIFF_LIMIT);
      if(!filenames.length)throw httpError(422,'这次变更没有可提供给 AI 的文本差异，请人工查看代码');
      const scope=reviewScope(fresh,prNumber);
      const res = await ai.reviewCode({
        repo: fresh.github.fullName,
        branch,
        base,
        diff,
        framework: {modules:fresh.framework.modules,tech:fresh.framework.tech,interfaces:fresh.framework.interfaces,techConstraints:fresh.techConstraints},
        architecture: {layers:fresh.architecture.layers,folders:fresh.architecture.folders,decisions:fresh.architecture.decisions},
        requirements:fresh.clarify.summary,workItems:scope.workItems,filenames,
        signal:req.agentSignal,
      });
      if (prInfo) {
        const latest = await getGithubPullRequest(doc.github.fullName, prNumber);
        if (latest.state!=='open'||latest.headSha !== prInfo.headSha || latest.baseSha !== prInfo.baseSha||latest.base!==prInfo.base) throw httpError(409, 'PR 在 AI 审核期间已更新或关闭，请重新审核');
      } else {
        const latestVersions = await Promise.all([
          getGithubBranchSha(doc.github.fullName, base),
          getGithubBranchSha(doc.github.fullName, branch),
        ]);
        if (latestVersions.some((sha, index) => sha !== branchVersions[index])) throw httpError(409, '代码分支在 AI 审核期间已更新，请重新审核');
      }
      const review = {
        id: 'rv_' + randomBytes(6).toString('hex'),
        at: new Date().toISOString(),
        branch,
        base,
        verdict: res.review.verdict,
        summary: res.review.summary,
        findings: (res.review.findings || []).slice(0, 20),
        stats: { files: prInfo?.changedFiles || compare.totalFiles || compare.files.length,
          additions: compare.files.reduce((n, f) => n + f.additions, 0), deletions: compare.files.reduce((n, f) => n + f.deletions, 0),
          partial: partial || compare.files.length < (compare.totalFiles || prInfo?.changedFiles || compare.files.length),
          ...(scope.omitted?{omittedWorkItems:scope.omitted}:{}) },
        commit: prInfo?.headSha || compare.commits.at(-1)?.sha || null,
        baseCommit: prInfo?.baseSha || null,
        baselineBound:!!fresh.baseline,
        designRevs:fresh.delivery?.baseline?.revs||null,
        scopeHash:scope.hash,
        pr: prNumber,
        prUrl: prInfo ? prInfo.url : '',
        status: 'ai_review',
        human: null,
        mergedAt: null,
        mergeCommit: '',
      };
      await updateV2Project(doc.project.id, (current) => {
        req.agentSignal?.throwIfAborted();
        if (current.project.archived||current.github?.fullName !== doc.github.fullName || projectAccess(current, req).role !== 'owner') throw httpError(409, '项目权限或仓库已更新');
        assertCurrentReview(current,review);
        if(prInfo)cacheOpenPull(current,prInfo,{title:prInfo.title,user:prInfo.user,head:branch,base,headSha:prInfo.headSha,baseSha:prInfo.baseSha});
        current.reviews.unshift(review);
      });
      await journal.checkpoint('saved');
      return { review };
    },{project:doc.project.id,repo:doc.github.fullName,pr:prNumber});
    return sendJson(res, 202, { ok: true, job: readJob(job.id) });
  }

  if (path === '/api/v2/project/review/human' && method === 'POST') {
    const body = await readBody(req);
    const doc = await requireV2Doc(body.project);
    const selected = doc.reviews.find((item) => item.id === body.review);
    if (!selected) throw httpError(404, '审核记录不存在');
    assertCurrentReview(doc,selected);
    const note=safeText(body.note,2000).trim();
    let checks;
    if (selected.pr) {
      if (!doc.github) throw httpError(409, '项目仓库已更新');
      const pr = await getGithubPullRequest(doc.github.fullName, selected.pr);
      if (pr.state !== 'open' || !matchesReview(pr,selected)) {
        throw httpError(409, 'PR 已更新，请先重新审核');
      }
      if(body.approved){
        checks=await getCommitChecks(doc.github.fullName,pr.headSha);
        const latest=await getGithubPullRequest(doc.github.fullName,selected.pr);
        if(latest.state!=='open'||!matchesReview(latest,selected))throw httpError(409,'PR 已更新，请先重新审核');
      }
    }
    const next = await updateV2Project(doc.project.id, async (current) => {
      if (projectAccess(current, req).role !== 'owner') throw httpError(403, '只有项目负责人可以复核');
      if(current.project.archived||current.github?.fullName!==doc.github?.fullName)throw httpError(409,'项目或仓库已变化');
      const review = current.reviews.find((item) => item.id === body.review);
      if (!review) throw httpError(404, '审核记录不存在');
      assertCurrentReview(current,review);
      if (review.pr && current.reviews.find((item) => item.pr === review.pr)?.id !== review.id) throw httpError(409, '请复核最新的审核结果');
      if (review.status === 'merged') throw httpError(409, 'PR 已合并');
      if(body.approved&&checks){
        const evidence=await mergeEvidence(current,checks,review);
        if(evidence.needsNote&&!note)throw httpError(400,evidence.reasons.join('。')+'。请记录继续合并的理由。');
      }else if (body.approved && (review.verdict !== 'pass' || review.stats?.partial) && !note) {
        throw httpError(400, '请记录继续合并的理由');
      }
      recordHumanReview(current,req,review,Boolean(body.approved),note);
    });
    return sendJson(res, 200, { ok: true, review: next.reviews.find((item) => item.id === body.review), ...v2Payload(next) });
  }

  if (path === '/api/v2/project/review/merge' && method === 'POST') {
    const body = await readBody(req);
    const {doc} = await requireProject(req,body.project,'owner');
    const review = (doc.reviews || []).find((r) => r.id === body.review);
    if (!review) throw httpError(404, '审核记录不存在');
    if (!review.pr) throw httpError(400, '这条审核没有关联 PR');
    const approval=req.viaApproval;
    if(!approval){
      const actor={kind:'user',id:req.actor?.id,login:req.actor?.login||'本地用户',name:req.actor?.name||'本地用户'};
      const thread=await agent.ensureThread(doc);
      const run=await agent.startMergeApproval(thread,{pr:review.pr,reviewId:review.id},agentServices(req,actor));
      if(run.merged)return sendJson(res,200,{ok:true,merged:run.merged});
      return sendJson(res,202,{ok:true,runId:run.id,threadId:thread.id,approvalId:run.pending.id});
    }
    const guard=approval.details?.guard;
    if(approval.kind!=='merge'||approval.status!=='approved'||approval.resolvedBy?.kind!=='user'||
      !guard||guard.pr!==review.pr||guard.review!==review.id)throw httpError(409,'需要批准当前 PR 的合并请求');
    if(doc.project.archived||doc.github?.fullName!==approval.details.repo)throw httpError(409,'项目或仓库已变化');
    let pr=await getGithubPullRequest(doc.github.fullName,review.pr);
    const recorded=review.human?.approvalId===approval.id&&recordedMerge(pr,review);
    if(recorded)return sendJson(res,200,{ok:true,merged:recorded});
    if(!sameApprovalVersion(doc,approval)||!unchangedHumanReview(review,approval))throw httpError(409,'审核已更新，请重新发起审批');
    assertCurrentReview(doc,review);
    if (doc.reviews.find((item) => item.pr === review.pr)?.id !== review.id) throw httpError(409, '请复核最新的审核结果');
    if (!matchesReview(pr,review)) {
      throw httpError(409, 'PR 提交或目标分支已变化，请重新审核');
    }
    if (pr.base !== doc.github.defaultBranch || (pr.state !== 'open' && !pr.merged)) throw httpError(409, '只支持合并目标为默认分支的打开 PR');
    if(pr.merged)throw httpError(409,'GitHub 上的 PR 已合并，请同步仓库状态');
    const note=safeText(body.note,2000).trim();
    const reviewer={actor:approval.resolvedBy};
    const repo=doc.github.fullName;
    const validateMerge=async(current,selected)=>{
      const approvingAccess=projectAccess(current,{actor:approval.resolvedBy,workspaceAdmin:await isWorkspaceAdmin(approval.resolvedBy)});
      if(projectAccess(current,req).role!=='owner'||approvingAccess.role!=='owner'||
        current.project.archived||current.github?.fullName!==repo||selected?.id!==review.id||
        current.github.defaultBranch!==guard.baseBranch||!sameApprovalVersion(current,approval))throw httpError(409,'审核记录或项目权限已更新');
      pr=await getGithubPullRequest(repo,review.pr);
      if(!matchesReview(pr,selected)||pr.state!=='open'||pr.merged)throw httpError(409,'PR 提交或目标分支已变化，请重新审核');
      const checks=await getCommitChecks(repo,pr.headSha);
      assertMergeEvidence(await mergeEvidence(current,checks,selected),note);
      pr=await getGithubPullRequest(repo,review.pr);
      if(!matchesReview(pr,selected)||pr.state!=='open'||pr.merged)throw httpError(409,'检查期间 PR 已变化，请重新审核');
      if(exclusiveJobs.has(current.project.id+':check'))throw httpError(409,'Weft 隔离检查仍在运行，请等待完成');
      req.agentSignal?.throwIfAborted();
    };
    // Persist the human decision before sending the irreversible request.
    await updateV2Project(doc.project.id,async current=>{
      const selected=current.reviews.find(item=>item.pr===review.pr);
      if(!selected||!unchangedHumanReview(selected,approval))throw httpError(409,'审核记录已更新');
      await validateMerge(current,selected);
      recordHumanReview(current,reviewer,selected,true,note,'approval');
      selected.human.approvalId=approval.id;
    });
    let result;
    const saveResult=invoke=>updateV2Project(doc.project.id,async current=>{
      const selected=current.reviews.find(item=>item.id===review.id);
      if(current.github?.fullName!==repo||!selected||selected.human?.approvalId!==approval.id||!selected.human.approved)
        throw httpError(409,'审核记录已更新');
      if(invoke){
        const latest=current.reviews.find(item=>item.pr===review.pr);
        await validateMerge(current,latest);
        try{
          const response=await mergeGithubPullRequest(repo,review.pr,'merge',review.commit);
          if(!response.merged)throw httpError(409,'GitHub 未合并 PR，请检查仓库规则');
          result={merged:true,sha:/^[a-f0-9]{40}$/i.test(response.sha)?response.sha:''};
        }catch(error){
          const status=error.upstreamStatus??error.status;
          if(status>=400&&status<500&&![408,429].includes(status))throw httpError(409,'GitHub 拒绝合并。请检查分支保护、冲突和集成权限后重新发起审批。');
          throw httpError(409,'Weft 未收到 GitHub 的合并确认。请同步并核对 PR 状态。');
        }
      }
      if(selected.status==='merged'&&selected.mergeCommit===result.sha)return false;
      if(!recordReviewedMerge(current,selected,{...pr,merged:true,mergeCommit:result.sha},reviewer.actor.login||'本地用户'))
        throw httpError(409,'GitHub 合并记录与审核不一致，请同步仓库状态');
    });
    let next;
    try{next=await saveResult(true);}
    catch(error){
      if(!result?.merged)throw error;
      for(let attempt=0;attempt<3&&!next;attempt++){
        await delay(50*(attempt+1));
        try{next=await saveResult(false);}catch{/* Retry persistence only. */}
      }
      if(!next){
        const message='GitHub 已合并 PR #'+review.pr+(result.sha?'（'+result.sha+'）':'')+'，Weft 保存结果失败。请同步并核对仓库记录。';
        throw httpError(409,message,{code:'PARTIAL_STATE',sha:result.sha});
      }
    }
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
      const nextModules = await fillReviewChecklists(ai, modules);
      retainModuleGrants(fresh, nextModules);
      fresh.framework.modules = nextModules;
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
    if(!Array.isArray(body.tasks)||body.tasks.some(row=>!row||typeof row!=='object'||Array.isArray(row)))throw httpError(422,'工作项格式错误');
    const rows=body.tasks.map(({pull,aiRun,...row})=>row);
    const next = await saveV2Tasks(doc, rows);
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
    const inMemory=jobs.get(id);
    if(inMemory&&!(inMemory.project&&inMemory.finishedAt&&Date.now()-inMemory.finishedAt>JOB_TTL)){
      const job=readJob(id),project=jobs.get(id)?.project;
      if(project)await requireProject(req,project);
      return sendJson(res,200,{ok:true,job});
    }
    if(inMemory)jobs.delete(id);
    const saved=await deliveryJournal.read(id);
    if(!saved||(githubOAuthRequired()&&saved.actorId!==req.actor?.id))throw httpError(404,'任务不存在');
    await requireProject(req,saved.project);
    const record=jobRecord(saved);
    return sendJson(res,200,{ok:true,job:{...record,elapsedMs:(saved.finishedAt||saved.updatedAt)-saved.startedAt,
      status:saved.status==='done'?'done':'error',result:saved.status==='done'?{deliveryRecord:record}:null,
      error:saved.status==='done'?null:{message:'交付操作未确认完成。请在交付记录核对已创建的分支或 PR，再决定是否重试。'}}});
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
  const versioned=url.pathname.match(/^\/static\/([^/]+)\/([a-zA-Z0-9_-]+\.(?:js|css))$/);
  if(url.pathname.startsWith('/static/')&&versioned?.[1]!==VERSION)throw httpError(404,'静态资源已更新，请刷新页面');
  const path=versioned?'/'+versioned[2]:url.pathname==='/'?'/index.html':url.pathname;
  const file = resolve(PUBLIC, '.' + path);
  const sendPage=async()=>{
    const template=await readFile(join(PUBLIC,'index.html'),'utf8');
    const html=template.replaceAll('{{WEFT_VERSION}}',VERSION);
    return send(res,200,html,MIME['.html'],{'Content-Length':Buffer.byteLength(html)});
  };
  if (file !== resolve(PUBLIC) && !file.startsWith(resolve(PUBLIC) + sep)) {
    throw httpError(403, 'forbidden');
  }
  try {
    if(path==='/index.html')return await sendPage();
    const body=await readFile(file);
    return send(res,200,body,MIME[extname(file)]||'application/octet-stream',{'Content-Length':body.length});
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
    // 前端是单页应用：未知路径回落到 index.html
    if(!extname(path))return sendPage();
    throw httpError(404, 'not found: ' + path);
  }
}

// ── 服务 ─────────────────────────────────────────────────────────
const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://127.0.0.1');
  try {
    const preview = previewRoute(url.pathname);
    if (preview) {
      if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) throw httpError(405, '预览只允许读取请求');
      return await proxyWorkspacePreview(preview[1], preview[2], req, res, (preview[3] || '/') + url.search);
    }
    if (url.pathname === '/healthz') {
      return sendJson(res, 200, { ok: true, app: 'weft', version: VERSION, ai: { configured: aiConfigured() } });
    }
    if (url.pathname.startsWith('/api/')) {
      const path=url.pathname;
      const resolveScope=()=>{
        const body=req.parsedBody;
        if(/^\/api\/v2\/(project|clarify|framework|architecture|progress)\//.test(path)&&/^p_[a-f0-9]{8}$/.test(body?.project||''))return body.project;
        if(/^\/api\/v2\/ideas\/(ask|analyze)$/.test(path)&&/^i_[a-f0-9]{8}$/.test(body?.idea||''))return body.idea;
        return 'workspace';
      };
      return await requestContext.run(req,()=>modelMeter.run(meterFor(resolveScope),()=>handleApi(req,res,url)));
    }
    return await serveStatic(req, res, url);
  } catch (err) {
    const status = Number(err && err.status) || 500;
    if(res.headersSent){res.end();return;}
    const payload = { error: safeText((err && err.message) || err,800) };
    if (err && err.detail) payload.detail = err.detail;
    if (status >= 500) console.error('[weft]', req.method, safeLogPath(url.pathname), safeText(err && err.message || err,500));
    return sendJson(res, status, payload);
  }
});

server.requestTimeout = 300000;
server.headersTimeout = 60000;

process.on('uncaughtException', (error) => {
  console.error('[weft] uncaughtException', safeText(error?.message || error,500));
});
process.on('unhandledRejection', (error) => {
  console.error('[weft] unhandledRejection', safeText(error?.message || error,500));
});

export function startServer() {
  const port = Number(process.env.PORT || 3410);
  const host = process.env.HOST || '127.0.0.1';
  const interval = Number(process.env.LOOM_GITHUB_SYNC_MS || 60 * 1000);
  setMergeSyncListener(async(doc,recovered)=>{
    const thread=await agent.ensureThread(doc);
    for(const {pr,commit} of recovered)await appendAgent(thread,null,'system.notice',{kind:'system'},
      {code:'GITHUB_MERGE_SYNCED',message:'已从 GitHub 补登记 PR #'+pr+' 的合并提交 '+commit.slice(0,12)+'。'});
  });
  startAutoSync(interval > 0 ? interval : 60 * 1000);
  startBackupScheduler();
  server.listen(port, host, () => {
    if(process.env.NODE_ENV==='test')return;
    console.log('织序 Weft  http://' + host + ':' + port);
    console.log('  /api/report   四关判据与进度');
    console.log('  /api/graph    规格图谱与追溯');
    console.log('  /api/ai/*     DeepSeek 生成层' + (aiConfigured() ? '' : '（未配置 key）'));
    console.log('  /healthz      健康检查');
  });
  return server;
}

if (process.argv[1] && process.argv[1].endsWith('server/index.mjs')) startServer();
