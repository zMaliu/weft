// 项目注册表：种子快照（只读事实）+ AI 生成项目（data/projects）+ 运行时人工补链（data/runtime）。
// 快照永不被运行时改写；人工补链以覆盖层叠加，保证「同一快照 + 同一覆盖层 = 同一份报告」。

import { readFile, writeFile, mkdir, readdir, rename } from 'node:fs/promises';
import { dirname, isAbsolute, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';
import { buildReport } from './report.mjs';
import { toSeed } from './workspace.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '..');
const DATA = join(APP, 'data');
const PROJECTS = join(DATA, 'projects');
const RUNTIME = join(DATA, 'runtime');
const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;

const clone = (x) => JSON.parse(JSON.stringify(x));

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function listJson(dir) {
  try {
    return (await readdir(dir)).filter((name) => name.endsWith('.json')).sort();
  } catch {
    return [];
  }
}

async function writeJsonAtomic(path, value) {
  const tmp = path + '.tmp-' + process.pid;
  await writeFile(tmp, JSON.stringify(value, null, 2) + '\n', 'utf8');
  await rename(tmp, path);
}

function safeId(id) {
  if (typeof id !== 'string' || !SAFE_ID.test(id)) throw httpError(400, '非法项目 ID：' + id);
  return id;
}

export function httpError(status, message, detail) {
  const err = new Error(message);
  err.status = status;
  if (detail) err.detail = detail;
  return err;
}

export function seedPath() {
  const raw = process.env.LOOM_SEED || 'data/seed-linli.json';
  return isAbsolute(raw) ? raw : join(APP, raw);
}

export function relativeToApp(file) {
  return relative(APP, file);
}

async function overridePath(projectId) {
  return join(RUNTIME, 'overrides-' + safeId(projectId) + '.json');
}

async function loadOverrides(projectId) {
  try {
    return await readJson(await overridePath(projectId));
  } catch (err) {
    if (err.code === 'ENOENT') return null;
    throw err;
  }
}

// 覆盖层只允许改「人的判断」，不允许改规格事实本身。
function applyOverrides(seed, overrides) {
  if (!overrides) return seed;
  const out = clone(seed);
  out.node4 = out.node4 || {};
  if (Array.isArray(overrides.manualLinks)) {
    out.node4.manualLinks = [...(out.node4.manualLinks || []), ...overrides.manualLinks];
  }
  if (Array.isArray(overrides.blockedDecisions)) {
    out.node4.blockedDecisions = [...(out.node4.blockedDecisions || []), ...overrides.blockedDecisions];
  }
  return out;
}

export async function listProjectFiles() {
  const seeds = (await listJson(DATA))
    .filter((name) => /^seed-.*\.json$/.test(name))
    .map((name) => join(DATA, name));
  const generated = (await listJson(PROJECTS)).map((name) => join(PROJECTS, name));
  const seen = new Set();
  const files = [];
  for (const file of [seedPath(), ...seeds, ...generated]) {
    const key = join(file);
    if (seen.has(key)) continue;
    seen.add(key);
    files.push(file);
  }
  return files;
}

async function makeProjectEntry(file, seed) {
  const id = seed?.project?.id;
  if (!id) return null;
  return {
    id,
    seed: applyOverrides(seed, await loadOverrides(id)),
    base: seed,
    file,
    source: file.startsWith(PROJECTS) ? 'generated' : 'seed',
  };
}

export async function findProject(projectId) {
  safeId(projectId);
  // 默认快照优先：同一 project.id 可能有多份时间点快照（基线 / 决策落地后），
  // 以 LOOM_SEED 指定的那一份为准，避免「id 相同但内容不同」时选中错误的时间点。
  const preferred = seedPath();
  const files = await listProjectFiles();
  const ordered = [preferred, ...files.filter((f) => f !== preferred)];
  for (const file of ordered) {
    let seed;
    try {
      seed = toSeed(await readJson(file));
    } catch {
      continue;
    }
    if (seed?.project?.id !== projectId) continue;
    return makeProjectEntry(file, seed);
  }
  return null;
}

export async function defaultProject() {
  const path = seedPath();
  try {
    const seed = await readJson(path);
    const entry = await makeProjectEntry(path, seed);
    if (entry) return entry;
  } catch {
    /* 默认快照缺失时退回第一个可读项目 */
  }
  for (const file of await listProjectFiles()) {
    try {
      const seed = await readJson(file);
      const entry = await makeProjectEntry(file, seed);
      if (entry) return entry;
    } catch {
      continue;
    }
  }
  throw httpError(500, '没有可用的规格快照');
}

export async function resolveProject(projectId) {
  if (projectId) {
    const found = await findProject(projectId);
    if (!found) throw httpError(404, '项目不存在：' + projectId);
    return found;
  }
  return defaultProject();
}

function summarize(projectId, seed, meta) {
  const report = buildReport(seed);
  return {
    id: projectId,
    name: report.project.name,
    release: report.project.release,
    generatedAt: report.project.generatedAt,
    owner: report.project.owner || null,
    ...meta,
    gatesDone: report.gatesDone,
    gatesTotal: report.gatesTotal,
    currentNode: report.currentNode,
    currentNodeName: report.currentNodeName,
    check: report.check,
    progress: {
      weightedPct: report.progress.headline.weightedPct,
      completedWeightPct: report.progress.headline.completedWeightPct,
      naiveTaskPct: report.progress.headline.naiveTaskPct,
    },
    attribution: {
      rate: report.attribution.rate,
      attributed: report.attribution.attributed,
      total: report.attribution.total,
      orphaned: report.attribution.orphaned,
    },
    stats: report.stats,
  };
}

export async function listProjects() {
  const defaultId = (await defaultProject().catch(() => null))?.id || null;
  const out = [];
  const seen = new Set();
  for (const file of await listProjectFiles()) {
    let seed;
    try {
      seed = await readJson(file);
    } catch {
      continue;
    }
    seed = toSeed(seed);
    const id = seed?.project?.id;
    if (!id || seen.has(id)) continue;
    seen.add(id);
    try {
      const applied = applyOverrides(seed, await loadOverrides(id));
      out.push(summarize(id, applied, {
        source: file.startsWith(PROJECTS) ? 'generated' : 'seed',
        file: relativeToApp(file),
        isDefault: id === defaultId,
      }));
    } catch {
      /* 单份坏快照不影响整份项目列表 */
    }
  }
  return { default: defaultId, projects: out };
}

export async function saveProject(seed) {
  const id = seed?.project?.id;
  if (!id) throw httpError(400, '项目缺少 project.id');
  safeId(id);
  await mkdir(PROJECTS, { recursive: true });
  const path = join(PROJECTS, id + '.json');
  await writeJsonAtomic(path, seed);
  return { id, file: relativeToApp(path), source: 'generated' };
}

export async function saveOverrides(projectId, overrides) {
  await mkdir(RUNTIME, { recursive: true });
  const path = await overridePath(projectId);
  await writeJsonAtomic(path, overrides);
  return path;
}

// 人工补链：把人的判断变成可审计的事实，但不改写快照。
export async function addManualLink({ projectId, sha, task, reason, by }) {
  if (!sha || !task) throw httpError(400, '缺少 sha 或 task');
  if (!reason || String(reason).trim().length < 4) throw httpError(400, '补链必须写下理由（至少 4 个字）');
  const found = await findProject(projectId);
  if (!found) throw httpError(404, '项目不存在：' + projectId);
  const project = found.seed;
  if (!project.node4?.tasks?.some((t) => t.id === task)) throw httpError(404, '任务不存在：' + task);
  const commit = (project.node4.commits || []).find((c) => c.sha === sha || c.sha.startsWith(sha));
  if (!commit) throw httpError(404, '提交不存在：' + sha);
  const existingTrailer = commit.trailers?.Task;
  if (existingTrailer && project.node4.tasks.some((t) => t.id === existingTrailer)) {
    throw httpError(409, '该提交已有可归因 trailer（' + existingTrailer + '），不需要人工补链');
  }
  const overrides = (await loadOverrides(found.id)) || {};
  const links = Array.isArray(overrides.manualLinks) ? overrides.manualLinks : [];
  const link = {
    sha: commit.sha,
    task,
    by: by || project.project.owner || 'local',
    at: new Date().toISOString(),
    reason: String(reason).trim(),
  };
  overrides.manualLinks = [...links.filter((x) => x.sha !== commit.sha), link];
  await saveOverrides(found.id, overrides);
  return { link, file: relativeToApp(await overridePath(found.id)) };
}
