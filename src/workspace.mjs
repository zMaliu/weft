// 工作区：一个项目 = 四个阶段 ×（基准版 + 修改版）。
// 基准版是「事实」，修改版是「草稿」；AI 只改草稿，人确认后才把草稿提升为基准版。
// 存储：data/projects/<id>.json（schemaVersion 2）。旧的 seed 快照仍只读，作为 CLI/迁移样本。

import { readFile, writeFile, readdir, mkdir, rename } from 'node:fs/promises';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { randomBytes } from 'node:crypto';
import { makeProject, STAGES } from './spec/model.mjs';
import { runGates } from './gates/index.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '..');
export const PROJECTS_DIR = process.env.LOOM_PROJECTS_DIR || join(APP, 'data/projects');

const NODES = ['node1', 'node2', 'node3', 'node4'];
const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const STAGE_BY_KEY = Object.fromEntries(STAGES.map((s) => [s.key, s]));

const clone = (x) => JSON.parse(JSON.stringify(x));
const nowIso = () => new Date().toISOString();

export const EMPTY = {
  node1: {
    idea: '',
    clarifications: [],
    modules: [],
    decisions: [],
    mvpSlice: { version: 'v0.1', included: [], deferred: [], rejectedCandidates: [] },
    openQuestions: [],
  },
  node2: { scenarios: [], exemptions: [], rejectedCandidates: [] },
  node3: { contracts: [] },
  node4: { tasks: [], commits: [], evidence: [], blockedDecisions: [], manualLinks: [] },
};

export function workspaceError(status, message, detail) {
  const err = new Error(message);
  err.status = status;
  if (detail) err.detail = detail;
  return err;
}

function safeId(id) {
  if (typeof id !== 'string' || !SAFE_ID.test(id)) throw workspaceError(400, '非法项目 ID：' + id);
  return id;
}

function stageName(node) {
  const meta = STAGE_BY_KEY[node];
  return meta ? '节点' + meta.order + ' · ' + meta.name : node;
}

function withDefaults(node, content) {
  const base = clone(EMPTY[node]);
  if (!content || typeof content !== 'object') return base;
  const merged = { ...base, ...content };
  if (node === 'node1') {
    merged.mvpSlice = { ...base.mvpSlice, ...(content.mvpSlice || {}) };
  }
  for (const key of Object.keys(base)) {
    if (Array.isArray(base[key]) && !Array.isArray(merged[key])) merged[key] = [];
  }
  return merged;
}

// ── 旧快照（schemaVersion 1：project + node1..node4）→ 工作区 ──────────
export function normalizeDoc(raw) {
  if (!raw || typeof raw !== 'object') throw workspaceError(422, '项目文件不是合法对象');
  if (raw.schemaVersion === 2 && raw.stages) {
    const project = raw.project || {};
    if (!project.id) throw workspaceError(422, '项目缺少 id');
    const stages = {};
    for (const node of NODES) {
      const src = raw.stages[node] || {};
      const baseline = src.baseline ? withDefaults(node, src.baseline) : null;
      const draft = src.draft ? withDefaults(node, src.draft) : null;
      stages[node] = {
        baseline,
        draft,
        updatedAt: src.updatedAt || project.updatedAt || nowIso(),
        history: Array.isArray(src.history) ? src.history.slice(-20) : [],
      };
    }
    return {
      schemaVersion: 2,
      project: {
        id: project.id,
        name: project.name || '未命名项目',
        idea: project.idea || (stages.node1.draft?.idea || stages.node1.baseline?.idea || ''),
        owner: project.owner || '',
        createdAt: project.createdAt || nowIso(),
        updatedAt: project.updatedAt || nowIso(),
      },
      stages,
    };
  }
  // v1：四份快照直接成为四关基准版
  const project = raw.project || {};
  const stages = {};
  for (const node of NODES) {
    stages[node] = {
      baseline: withDefaults(node, raw[node]),
      draft: null,
      updatedAt: project.generatedAt || nowIso(),
      history: [],
    };
  }
  return {
    schemaVersion: 2,
    project: {
      id: project.id,
      name: project.name || '未命名项目',
      idea: raw.node1?.idea || '',
      owner: project.owner || '',
      createdAt: project.generatedAt || nowIso(),
      updatedAt: project.generatedAt || nowIso(),
    },
    stages,
  };
}

/** 工作区文档 → 判据引擎可消费的 seed（基准版，或指定阶段用修改版替换）。 */
export function seedFromDoc(rawDoc, override = {}) {
  const doc = rawDoc.schemaVersion === 2 ? rawDoc : normalizeDoc(rawDoc);
  const pick = (node) => (override[node] ? withDefaults(node, override[node]) : (doc.stages[node].baseline || clone(EMPTY[node])));
  return {
    schemaVersion: 1,
    project: {
      id: doc.project.id,
      name: doc.project.name,
      owner: doc.project.owner || '',
      repo: '',
      branch: 'main',
      release: 'v0.1.0',
      generatedAt: doc.project.updatedAt || nowIso(),
      note: 'Loom 工作区基准版快照',
    },
    node1: pick('node1'),
    node2: pick('node2'),
    node3: pick('node3'),
    node4: pick('node4'),
  };
}

/** 兼容旧接口：把 v2 工作区文档视为一份 seed；v1 原样返回。 */
export function toSeed(raw) {
  if (raw && raw.schemaVersion === 2) return seedFromDoc(normalizeDoc(raw));
  return raw;
}

// ── 读写 ──────────────────────────────────────────────────────────
function docPath(id) {
  return join(PROJECTS_DIR, safeId(id) + '.json');
}

async function readJson(path) {
  return JSON.parse(await readFile(path, 'utf8'));
}

async function writeDoc(doc) {
  await mkdir(PROJECTS_DIR, { recursive: true });
  doc.schemaVersion = 2;
  doc.project.updatedAt = nowIso();
  const path = docPath(doc.project.id);
  const tmp = path + '.tmp-' + process.pid;
  await writeFile(tmp, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  await rename(tmp, path);
  return doc;
}

async function seedDocById(id) {
  let files = [];
  try {
    files = (await readdir(join(APP, 'data'))).filter((n) => /^seed-.*\.json$/.test(n));
  } catch {
    return null;
  }
  for (const name of files) {
    try {
      const raw = await readJson(join(APP, 'data', name));
      if (raw?.project?.id === id) return normalizeDoc(raw);
    } catch {
      continue;
    }
  }
  return null;
}

export async function readDoc(id) {
  safeId(id);
  try {
    return normalizeDoc(await readJson(docPath(id)));
  } catch (err) {
    if (err.code !== 'ENOENT') throw err;
  }
  return seedDocById(id);
}

export async function listDocs() {
  let names = [];
  try {
    names = (await readdir(PROJECTS_DIR)).filter((n) => n.endsWith('.json'));
  } catch {
    return [];
  }
  const docs = [];
  for (const name of names) {
    try {
      const doc = normalizeDoc(await readJson(join(PROJECTS_DIR, name)));
      if (doc.project.id === name.replace(/\.json$/, '')) docs.push(doc);
    } catch {
      /* 单个坏文件不影响列表 */
    }
  }
  docs.sort((a, b) => String(b.project.updatedAt).localeCompare(String(a.project.updatedAt)));
  return docs;
}

export async function saveDoc(doc) {
  return writeDoc(doc);
}

// ── 创建 / 草稿 / 提升 ─────────────────────────────────────────────
function defaultName(idea) {
  const text = String(idea || '').replace(/\s+/g, ' ').trim();
  return text ? text.slice(0, 14) : '未命名项目';
}

export async function createDoc({ idea, name }) {
  const text = typeof idea === 'string' ? idea.trim() : '';
  if (text.length < 6) throw workspaceError(400, '请用一句话说清「想做点什么」（至少 6 个字）');
  const id = 'prj_' + randomBytes(4).toString('hex');
  const at = nowIso();
  const draft = clone(EMPTY.node1);
  draft.idea = text;
  const doc = {
    schemaVersion: 2,
    project: { id, name: String(name || '').trim() || defaultName(text), idea: text, owner: '', createdAt: at, updatedAt: at },
    stages: {
      node1: { baseline: null, draft, updatedAt: at, history: [] },
      node2: { baseline: null, draft: null, updatedAt: at, history: [] },
      node3: { baseline: null, draft: null, updatedAt: at, history: [] },
      node4: { baseline: null, draft: null, updatedAt: at, history: [] },
    },
  };
  await writeDoc(doc);
  return doc;
}

export async function saveDraft(doc, node, draft) {
  assertNode(node);
  if (!draft || typeof draft !== 'object' || Array.isArray(draft)) throw workspaceError(400, '修改版必须是对象');
  doc.stages[node].draft = withDefaults(node, draft);
  doc.stages[node].updatedAt = nowIso();
  await saveDoc(doc);
  return doc;
}

export async function discardDraft(doc, node) {
  assertNode(node);
  doc.stages[node].draft = null;
  doc.stages[node].updatedAt = nowIso();
  await saveDoc(doc);
  return doc;
}

export async function promoteDraft(doc, node) {
  assertNode(node);
  const stage = doc.stages[node];
  if (!stage.draft) throw workspaceError(409, '还没有修改版，无法更新基准版');
  stage.history = [...(stage.history || []), { at: nowIso(), note: '更新基准版' }].slice(-20);
  stage.baseline = stage.draft;
  stage.draft = null;
  stage.updatedAt = nowIso();
  await saveDoc(doc);
  return doc;
}

function assertNode(node) {
  if (!NODES.includes(node)) throw workspaceError(400, '未知阶段：' + node);
}

// ── 判据 / 视图 ───────────────────────────────────────────────────
function isEmptyStage(node, content) {
  if (!content) return true;
  if (node === 'node1') return (content.modules || []).length === 0;
  if (node === 'node2') return (content.scenarios || []).length === 0;
  if (node === 'node3') return (content.contracts || []).length === 0;
  if (node === 'node4') return (content.tasks || []).length === 0 && (content.evidence || []).length === 0;
  return false;
}

export function stageGate(doc, node, which = 'baseline') {
  const content = which === 'draft' ? doc.stages[node]?.draft : doc.stages[node]?.baseline;
  if (!content || isEmptyStage(node, content)) return null;
  const seed = seedFromDoc(doc, { [node]: content });
  const gates = runGates(makeProject(seed));
  const g = gates[node];
  return {
    ok: g.ok,
    passed: g.passed,
    total: g.total,
    checks: g.checks.map((c) => ({ id: c.id, title: c.title, passed: c.passed, detail: c.detail, offenders: c.offenders })),
  };
}

export function stagePayload(doc, node) {
  const stage = doc.stages[node];
  const meta = STAGE_BY_KEY[node];
  const index = NODES.indexOf(node);
  const unlocked = index === 0 || Boolean(doc.stages[NODES[index - 1]].baseline);
  return {
    key: node,
    order: meta.order,
    name: meta.name,
    question: meta.question,
    status: stage.draft ? 'draft' : stage.baseline ? 'baseline' : 'empty',
    hasBaseline: Boolean(stage.baseline),
    hasDraft: Boolean(stage.draft),
    unlocked,
    baseline: stage.baseline,
    draft: stage.draft,
    updatedAt: stage.updatedAt,
    history: stage.history || [],
    gate: stageGate(doc, node, 'baseline'),
    draftGate: stageGate(doc, node, 'draft'),
  };
}

export function projectPayload(doc) {
  return {
    project: {
      id: doc.project.id,
      name: doc.project.name,
      idea: doc.project.idea || doc.stages.node1.baseline?.idea || doc.stages.node1.draft?.idea || '',
      owner: doc.project.owner || '',
      createdAt: doc.project.createdAt,
      updatedAt: doc.project.updatedAt,
    },
    stages: Object.fromEntries(NODES.map((node) => [node, stagePayload(doc, node)])),
  };
}

export function homePayload(docs) {
  return {
    projects: docs.map((doc) => {
      const stages = {};
      for (const node of NODES) {
        const stage = doc.stages[node];
        const gate = stageGate(doc, node, 'baseline');
        stages[node] = {
          status: stage.draft ? 'draft' : stage.baseline ? 'baseline' : 'empty',
          hasBaseline: Boolean(stage.baseline),
          hasDraft: Boolean(stage.draft),
          unlocked: NODES.indexOf(node) === 0 || Boolean(doc.stages[NODES[NODES.indexOf(node) - 1]].baseline),
          passed: gate ? gate.passed : 0,
          total: gate ? gate.total : 0,
          ok: gate ? gate.ok : false,
        };
      }
      return {
        id: doc.project.id,
        name: doc.project.name,
        idea: doc.project.idea || doc.stages.node1.baseline?.idea || doc.stages.node1.draft?.idea || '',
        createdAt: doc.project.createdAt,
        updatedAt: doc.project.updatedAt,
        stages,
      };
    }),
  };
}

export const STAGE_NODES = NODES;
export { stageName };
