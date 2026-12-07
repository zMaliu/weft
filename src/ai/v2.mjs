// v2 AI：面向不懂工程用户的「想法验证 → 澄清 → 画像 → 框架 → 架构 → 建议」链路，
// 以及导入已有仓库时的结构分析（analyzeRepository）。
// 与 v1（规格四关）独立维护：这里不改任何旧函数行为，只复用 client / errors / run。
// 由 server 的 v2 API 调用；返回严格按约定 schema，失败语义与 v1 一致：
//   校验不过 → 带具体错误重试一次 → 仍不过抛 AiError(422, detail.errors)。

import { AiError } from './errors.mjs';
import { generateValidated } from './run.mjs';
import {
  buildAskClarifyMessages,
  buildSummarizeMessages,
  buildFrameworkMessages,
  buildRefineFrameworkMessages,
  buildAdviceMessages,
  buildValidateIdeaMessages,
  buildArchitectureMessages,
  buildRefineArchitectureMessages,
  buildAnalyzeRepositoryMessages,
} from './v2-prompts.mjs';

export const V2_METHODS = Object.freeze(['GET', 'POST', 'PUT', 'PATCH', 'DELETE']);
export const V2_ESTIMATES = Object.freeze([1, 2, 3, 5, 8]);
export const IDEA_VERDICTS = Object.freeze(['go', 'caution', 'no-go']);
const METHOD_SET = new Set(V2_METHODS);
const ESTIMATE_SET = new Set(V2_ESTIMATES);
const VERDICT_SET = new Set(IDEA_VERDICTS);

export { AiError };

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const arr = (v) => (Array.isArray(v) ? v : []);
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const num = (v) => {
  if (typeof v === 'number') return v;
  if (typeof v === 'string' && v.trim() !== '') {
    const n = Number(v.trim());
    return Number.isFinite(n) ? n : NaN;
  }
  return NaN;
};

function dedupe(list) {
  return [...new Set(list)];
}

function payloadText(value) {
  if (typeof value === 'string') return value.trim();
  if (value == null) return '';
  try {
    return JSON.stringify(value);
  } catch {
    return '';
  }
}

function checkIds(errors, label, items, pattern) {
  const seen = new Set();
  items.forEach((item, i) => {
    const id = str(item && item.id);
    if (!id) {
      errors.push(label + '[' + i + '].id: 不能为空');
      return;
    }
    if (!pattern.test(id)) errors.push(label + '[' + i + '].id: 不符合规范（' + id + '）');
    if (seen.has(id)) errors.push(label + '[' + i + '].id: 重复（' + id + '）');
    seen.add(id);
  });
  return seen;
}

function countRange(errors, label, list, min, max) {
  if (list.length < min || list.length > max) {
    errors.push(label + ': 数量为 ' + list.length + '，要求 ' + min + '~' + max);
  }
}

// ────────────── 1) 澄清追问 ──────────────

export function normalizeClarify(raw, options = {}) {
  const src = isObj(raw) ? raw : {};
  const round = Number(options.round) || 1;
  // 第 3 轮是最后一轮：强制收敛，不再问问题。
  if (round >= 3) return { questions: [], done: true, note: str(src.note) };
  return {
    questions: arr(src.questions).map((q) => {
      const o = isObj(q) ? q : {};
      return {
        id: str(o.id),
        q: str(o.q),
        why: str(o.why),
        options: arr(o.options).map(str).filter(Boolean),
      };
    }),
    done: src.done === true,
    note: str(src.note),
  };
}

export function validateClarify(raw, options = {}) {
  const round = Number(options.round) || 1;
  const previous = arr(options.previous);
  const node = normalizeClarify(raw, { round });
  const errors = [];

  if (round >= 3) {
    if (!node.done) errors.push('askClarify.done: 第 3 轮必须为 true');
    if (node.questions.length !== 0) errors.push('askClarify.questions: 第 3 轮必须为空');
  } else if (node.done) {
    if (node.questions.length !== 0) errors.push('askClarify.questions: done=true 时不应再有问题');
  } else {
    countRange(errors, 'askClarify.questions', node.questions, 3, 5);
  }

  const previousQuestions = new Set(previous.map((p) => str(p && p.q).toLowerCase()).filter(Boolean));
  const seen = new Set();
  node.questions.forEach((question, i) => {
    const at = 'askClarify.questions[' + i + ']';
    if (!question.id) errors.push(at + '.id: 不能为空');
    else if (!/^Q\d+$/.test(question.id)) errors.push(at + '.id: 不符合规范（' + question.id + '，例如 Q1）');
    if (question.id && seen.has(question.id)) errors.push(at + '.id: 重复（' + question.id + '）');
    if (question.id) seen.add(question.id);
    if (!question.q) errors.push(at + '.q: 不能为空');
    if (!question.why) errors.push(at + '.why: 不能为空（说明为什么现在必须问）');
    if (question.options.length < 2 || question.options.length > 4) {
      errors.push(at + '.options: 需要 2~4 个短选项（当前 ' + question.options.length + ' 个）');
    }
    if (question.q && previousQuestions.has(question.q.toLowerCase())) {
      errors.push(at + '.q: 不要重复已经问过的问题（' + question.q + '）');
    }
  });

  return { node, errors: dedupe(errors) };
}

// ────────────── 2) 需求画像 ──────────────

export function normalizeSummary(raw) {
  const src = isObj(raw) ? raw : {};
  const list = (v) => arr(v).map(str).filter(Boolean);
  return {
    users: str(src.users),
    goal: str(src.goal),
    inScope: list(src.inScope),
    outOfScope: list(src.outOfScope),
    constraints: list(src.constraints),
    success: list(src.success),
  };
}

export function validateSummary(raw) {
  const body = isObj(raw) && isObj(raw.summary) ? raw.summary : raw;
  const node = normalizeSummary(body);
  const errors = [];
  if (!node.users) errors.push('summary.users: 不能为空（写清楚给谁用）');
  if (!node.goal) errors.push('summary.goal: 不能为空（写清楚解决什么问题）');
  countRange(errors, 'summary.inScope', node.inScope, 1, 5);
  countRange(errors, 'summary.outOfScope', node.outOfScope, 1, 5);
  countRange(errors, 'summary.constraints', node.constraints, 1, 5);
  countRange(errors, 'summary.success', node.success, 1, 5);
  return { node, errors: dedupe(errors) };
}

// ────────────── 3) 初步框架 / 4) 框架精修 ──────────────

export function normalizeFramework(raw) {
  const src = isObj(raw) ? raw : {};
  return {
    modules: arr(src.modules).map((m) => {
      const o = isObj(m) ? m : {};
      return {
        id: str(o.id),
        name: str(o.name),
        responsibility: str(o.responsibility),
        outOfScope: arr(o.outOfScope).map(str).filter(Boolean),
      };
    }),
    tech: arr(src.tech).map((t) => {
      const o = isObj(t) ? t : {};
      return { name: str(o.name), why: str(o.why) };
    }),
    interfaces: arr(src.interfaces).map((it) => {
      const o = isObj(it) ? it : {};
      return {
        id: str(o.id),
        module: str(o.module),
        name: str(o.name),
        method: str(o.method).toUpperCase(),
        path: str(o.path),
        request: payloadText(o.request),
        response: payloadText(o.response),
      };
    }),
    tasks: arr(src.tasks).map((t) => {
      const o = isObj(t) ? t : {};
      return {
        id: str(o.id),
        module: str(o.module),
        title: str(o.title),
        estimate: num(o.estimate),
        status: str(o.status).toLowerCase() || 'todo',
        blocker: str(o.blocker),
      };
    }),
  };
}

export function validateFramework(raw) {
  const body = isObj(raw) && isObj(raw.framework) ? raw.framework : raw;
  const node = normalizeFramework(body);
  const errors = [];

  countRange(errors, 'framework.modules', node.modules, 3, 8);
  countRange(errors, 'framework.tech', node.tech, 1, 4);
  countRange(errors, 'framework.interfaces', node.interfaces, 3, 10);
  countRange(errors, 'framework.tasks', node.tasks, 5, 15);

  const moduleIds = checkIds(errors, 'framework.modules', node.modules, /^M\d+$/);
  node.modules.forEach((m, i) => {
    const at = 'framework.modules[' + i + ']' + (m.id ? '（' + m.id + '）' : '');
    if (!m.name) errors.push(at + '.name: 不能为空');
    if (!m.responsibility) errors.push(at + '.responsibility: 不能为空');
    if (m.outOfScope.length === 0) errors.push(at + '.outOfScope: 至少写 1 条「这块不做什么」');
  });

  node.tech.forEach((t, i) => {
    const at = 'framework.tech[' + i + ']';
    if (!t.name) errors.push(at + '.name: 不能为空');
    if (!t.why) errors.push(at + '.why: 不能为空（说明为什么选它）');
  });

  checkIds(errors, 'framework.interfaces', node.interfaces, /^I\d+$/);
  node.interfaces.forEach((it, i) => {
    const at = 'framework.interfaces[' + i + ']' + (it.id ? '（' + it.id + '）' : '');
    if (!it.name) errors.push(at + '.name: 不能为空');
    if (!it.module) errors.push(at + '.module: 不能为空');
    else if (!moduleIds.has(it.module)) errors.push(at + '.module: 指向不存在的模块 ' + it.module);
    if (!METHOD_SET.has(it.method)) errors.push(at + '.method: 只能是 ' + V2_METHODS.join('/') + '（当前 ' + (it.method || '空') + '）');
    if (!it.path) errors.push(at + '.path: 不能为空');
    else if (!it.path.startsWith('/')) errors.push(at + '.path: 必须以 / 开头（当前 ' + it.path + '）');
    if (!it.request) errors.push(at + '.request: 不能为空（一句话描述请求字段）');
    if (!it.response) errors.push(at + '.response: 不能为空（一句话描述返回字段）');
  });

  checkIds(errors, 'framework.tasks', node.tasks, /^T\d+$/);
  node.tasks.forEach((t, i) => {
    const at = 'framework.tasks[' + i + ']' + (t.id ? '（' + t.id + '）' : '');
    if (!t.title) errors.push(at + '.title: 不能为空');
    if (!t.module) errors.push(at + '.module: 不能为空');
    else if (!moduleIds.has(t.module)) errors.push(at + '.module: 指向不存在的模块 ' + t.module);
    if (!ESTIMATE_SET.has(t.estimate)) errors.push(at + '.estimate: 只能是 1/2/3/5/8（当前 ' + String(t.estimate) + '）');
    if (t.status !== 'todo') errors.push(at + '.status: 只能是 todo（当前 ' + (t.status || '空') + '）');
  });

  return { node, errors: dedupe(errors) };
}

// ────────────── 5) 进度建议 ──────────────

export function normalizeAdvice(raw) {
  const src = isObj(raw) ? raw : {};
  return {
    items: arr(src.items).map(str),
    risks: arr(src.risks).map(str),
  };
}

export function validateAdvice(raw) {
  const body = isObj(raw) && isObj(raw.advice) ? raw.advice : raw;
  const node = normalizeAdvice(body);
  const errors = [];
  countRange(errors, 'advice.items', node.items, 3, 5);
  countRange(errors, 'advice.risks', node.risks, 0, 3);
  node.items.forEach((item, i) => {
    if (!item) errors.push('advice.items[' + i + ']: 不能为空');
  });
  node.risks.forEach((risk, i) => {
    if (!risk) errors.push('advice.risks[' + i + ']: 不能为空');
  });
  return { node, errors: dedupe(errors) };
}

// ────────────── 6) 想法验证（值不值得做） ──────────────

export function normalizeIdeaAnalysis(raw) {
  const body = isObj(raw) && isObj(raw.analysis) ? raw.analysis : raw;
  const src = isObj(body) ? body : {};
  const list = (v) => arr(v).map(str).filter(Boolean);
  return {
    verdict: str(src.verdict).toLowerCase(),
    summary: str(src.summary),
    targetUsers: str(src.targetUsers),
    suggestedScope: list(src.suggestedScope),
    notNow: list(src.notNow),
    risks: list(src.risks),
    reasons: list(src.reasons),
    nextSteps: list(src.nextSteps),
    successSignals: list(src.successSignals),
  };
}

export function validateIdeaAnalysis(raw) {
  const node = normalizeIdeaAnalysis(raw);
  const errors = [];
  if (!VERDICT_SET.has(node.verdict)) {
    errors.push('analysis.verdict: 只能是 go/caution/no-go（当前 ' + (node.verdict || '空') + '）');
  }
  if (!node.summary) errors.push('analysis.summary: 不能为空（1~2 句白话结论）');
  if (!node.targetUsers) errors.push('analysis.targetUsers: 不能为空（一句话说清谁会用）');
  countRange(errors, 'analysis.suggestedScope', node.suggestedScope, 3, 6);
  countRange(errors, 'analysis.notNow', node.notNow, 1, 4);
  countRange(errors, 'analysis.risks', node.risks, 2, 4);
  countRange(errors, 'analysis.reasons', node.reasons, 3, 5);
  countRange(errors, 'analysis.nextSteps', node.nextSteps, 2, 4);
  countRange(errors, 'analysis.successSignals', node.successSignals, 2, 4);
  return { node, errors: dedupe(errors) };
}

// ────────────── 7) 代码架构设计 ──────────────

export function normalizeArchitecture(raw) {
  const body = isObj(raw) && isObj(raw.architecture) ? raw.architecture : raw;
  const src = isObj(body) ? body : {};
  return {
    layers: arr(src.layers).map((l) => {
      const o = isObj(l) ? l : {};
      return {
        name: str(o.name),
        responsibility: str(o.responsibility),
        folders: arr(o.folders).map(str).filter(Boolean),
      };
    }),
    folders: arr(src.folders).map((f) => {
      const o = isObj(f) ? f : {};
      return { path: str(o.path), purpose: str(o.purpose) };
    }),
    decisions: arr(src.decisions).map((d) => {
      const o = isObj(d) ? d : {};
      return { question: str(o.question), choice: str(o.choice), why: str(o.why) };
    }),
    status: str(src.status).toLowerCase() || 'draft',
  };
}

export function validateArchitecture(raw) {
  const node = normalizeArchitecture(raw);
  const errors = [];

  countRange(errors, 'architecture.layers', node.layers, 2, 6);
  countRange(errors, 'architecture.folders', node.folders, 4, 12);
  countRange(errors, 'architecture.decisions', node.decisions, 2, 5);

  node.layers.forEach((layer, i) => {
    const at = 'architecture.layers[' + i + ']';
    if (!layer.name) errors.push(at + '.name: 不能为空');
    if (!layer.responsibility) errors.push(at + '.responsibility: 不能为空');
    countRange(errors, at + '.folders', layer.folders, 1, 4);
  });

  const seenPaths = new Set();
  node.folders.forEach((folder, i) => {
    const at = 'architecture.folders[' + i + ']';
    if (!folder.path) {
      errors.push(at + '.path: 不能为空');
    } else {
      if (seenPaths.has(folder.path)) errors.push(at + '.path: 重复（' + folder.path + '）');
      seenPaths.add(folder.path);
      if (!/^[A-Za-z]/.test(folder.path)) errors.push(at + '.path: 必须以字母开头（例如 src/、app/、docs）（当前 ' + folder.path + '）');
      if (/\s/.test(folder.path)) errors.push(at + '.path: 不能包含空格（当前 ' + folder.path + '）');
    }
    if (!folder.purpose) errors.push(at + '.purpose: 不能为空');
  });

  node.decisions.forEach((decision, i) => {
    const at = 'architecture.decisions[' + i + ']';
    if (!decision.question) errors.push(at + '.question: 不能为空');
    if (!decision.choice) errors.push(at + '.choice: 不能为空');
    if (!decision.why) errors.push(at + '.why: 不能为空（说明取舍与边界）');
  });

  if (node.status !== 'draft') {
    errors.push('architecture.status: 只能是 draft（当前 ' + (node.status || '空') + '）');
  }

  return { node, errors: dedupe(errors) };
}

// ────────────── GitHub 活动（adviseProgress 可选输入） ──────────────

function normalizeGithub(github) {
  if (github == null) return null;
  if (!isObj(github)) {
    throw new AiError(400, 'adviseProgress 的 github 必须是对象', { code: 'AI_GITHUB_INVALID', field: 'github' });
  }
  return {
    repo: str(github.repo),
    commits: arr(github.commits).map((c) => {
      const o = isObj(c) ? c : {};
      return { message: str(o.message), author: str(o.author), date: str(o.date) };
    }),
    pulls: arr(github.pulls).map((p) => {
      const o = isObj(p) ? p : {};
      return { title: str(o.title), state: str(o.state) };
    }),
  };
}

// ────────────── 10) 导入仓库结构分析 ──────────────

function cleanRepoPath(path) {
  return str(path).replace(/^\.\//, '').replace(/\/+$/, '');
}

export function normalizeRepositoryAnalysis(raw) {
  const body = isObj(raw) && isObj(raw.analysis) ? raw.analysis : raw;
  const src = isObj(body) ? body : {};
  const pathList = (v) => arr(v).map(cleanRepoPath).filter(Boolean);
  return {
    summary: str(src.summary),
    modules: arr(src.modules).map((m) => {
      const o = isObj(m) ? m : {};
      return {
        name: str(o.name),
        responsibility: str(o.responsibility),
        outOfScope: arr(o.outOfScope).map(str).filter(Boolean),
        folders: pathList(o.folders),
      };
    }),
    tech: arr(src.tech).map((t) => {
      const o = isObj(t) ? t : {};
      return { name: str(o.name), why: str(o.why) };
    }),
    layers: arr(src.layers).map((l) => {
      const o = isObj(l) ? l : {};
      return {
        name: str(o.name),
        responsibility: str(o.responsibility),
        folders: pathList(o.folders),
      };
    }),
    folders: arr(src.folders).map((f) => {
      const o = isObj(f) ? f : {};
      return { path: cleanRepoPath(o.path), purpose: str(o.purpose) };
    }),
    decisions: arr(src.decisions).map((d) => {
      const o = isObj(d) ? d : {};
      return { question: str(o.question), choice: str(o.choice), why: str(o.why) };
    }),
  };
}

/**
 * @param raw AI 输出（可包一层 {analysis}）
 * @param options.treePaths 仓库 tree 的 path 集合（数组或 Set）， folders[].path 必须真实存在
 */
export function validateRepositoryAnalysis(raw, options = {}) {
  const node = normalizeRepositoryAnalysis(raw);
  const rawPaths = options.treePaths instanceof Set ? options.treePaths : new Set(arr(options.treePaths).map(cleanRepoPath).filter(Boolean));
  const treePaths = new Set([...rawPaths].map(cleanRepoPath).filter(Boolean));
  const errors = [];

  if (!node.summary) errors.push('analysis.summary: 不能为空（1~2 句说清这是什么项目）');
  countRange(errors, 'analysis.modules', node.modules, 3, 10);
  countRange(errors, 'analysis.tech', node.tech, 1, 5);
  countRange(errors, 'analysis.layers', node.layers, 2, 6);
  countRange(errors, 'analysis.folders', node.folders, 4, 15);
  countRange(errors, 'analysis.decisions', node.decisions, 2, 5);

  node.modules.forEach((module, i) => {
    const at = 'analysis.modules[' + i + ']';
    if (!module.name) errors.push(at + '.name: 不能为空');
    if (!module.responsibility) errors.push(at + '.responsibility: 不能为空');
  });

  node.tech.forEach((item, i) => {
    const at = 'analysis.tech[' + i + ']';
    if (!item.name) errors.push(at + '.name: 不能为空');
    if (!item.why) errors.push(at + '.why: 不能为空（说明它在项目里的作用）');
  });

  node.layers.forEach((layer, i) => {
    const at = 'analysis.layers[' + i + ']';
    if (!layer.name) errors.push(at + '.name: 不能为空');
    if (!layer.responsibility) errors.push(at + '.responsibility: 不能为空');
  });

  const seenPaths = new Set();
  node.folders.forEach((folder, i) => {
    const at = 'analysis.folders[' + i + ']';
    if (!folder.path) {
      errors.push(at + '.path: 不能为空');
    } else {
      if (seenPaths.has(folder.path)) errors.push(at + '.path: 重复（' + folder.path + '）');
      seenPaths.add(folder.path);
      if (treePaths.size > 0 && !treePaths.has(folder.path)) {
        errors.push(at + '.path: 不在仓库 tree 中（' + folder.path + '），只能从给定路径里选');
      }
    }
    if (!folder.purpose) errors.push(at + '.purpose: 不能为空');
  });

  node.decisions.forEach((decision, i) => {
    const at = 'analysis.decisions[' + i + ']';
    if (!decision.question) errors.push(at + '.question: 不能为空');
    if (!decision.choice) errors.push(at + '.choice: 不能为空');
    if (!decision.why) errors.push(at + '.why: 不能为空（说明取舍与边界）');
  });

  return { node, errors: dedupe(errors) };
}

// ────────────── 输入守卫 ──────────────

function requireIdea(idea, caller) {
  const text = str(idea);
  if (!text) throw new AiError(400, caller + ' 需要非空的 idea', { code: 'AI_IDEA_REQUIRED', field: 'idea' });
  return text;
}

function requireSummary(summary, caller) {
  if (!isObj(summary)) throw new AiError(400, caller + ' 需要 summary（需求画像）', { code: 'AI_SUMMARY_REQUIRED', field: 'summary' });
  return summary;
}

function requireFramework(framework, caller) {
  if (!isObj(framework)) throw new AiError(400, caller + ' 需要 framework（现有框架）', { code: 'AI_FRAMEWORK_REQUIRED', field: 'framework' });
  return framework;
}

function requireArchitecture(architecture, caller) {
  if (!isObj(architecture)) throw new AiError(400, caller + ' 需要 architecture（现有架构）', { code: 'AI_ARCHITECTURE_REQUIRED', field: 'architecture' });
  return architecture;
}

function requireRound(round) {
  if (round == null || round === '') return 1;
  const n = num(round);
  if (!Number.isInteger(n) || n < 1 || n > 3) {
    throw new AiError(400, 'askClarify 的 round 必须是 1~3 的整数', { code: 'AI_ROUND_INVALID', field: 'round', value: round });
  }
  return n;
}

function normalizeQa(qa) {
  return arr(qa).map((x) => {
    const o = isObj(x) ? x : {};
    return { q: str(o.q), a: str(o.a) };
  });
}

// ────────────── 对外五个函数 ──────────────

export async function askClarify(input = {}) {
  const src = isObj(input) ? input : {};
  const idea = requireIdea(src.idea, 'askClarify');
  const name = str(src.name);
  const round = requireRound(src.round);
  const previous = normalizeQa(src.previous);
  const { value } = await generateValidated({
    stage: 'v2:askClarify',
    messages: buildAskClarifyMessages({ idea, name, round, previous }),
    validate: (raw) => validateClarify(raw, { round, previous }),
  });
  return { questions: value.questions, done: value.done, note: value.note };
}

export async function summarize(input = {}) {
  const src = isObj(input) ? input : {};
  const idea = requireIdea(src.idea, 'summarize');
  const name = str(src.name);
  const qa = normalizeQa(src.qa);
  const { value } = await generateValidated({
    stage: 'v2:summarize',
    messages: buildSummarizeMessages({ idea, name, qa }),
    validate: (raw) => validateSummary(raw),
  });
  return { summary: value };
}

export async function generateFramework(input = {}) {
  const src = isObj(input) ? input : {};
  const idea = requireIdea(src.idea, 'generateFramework');
  const summary = requireSummary(src.summary, 'generateFramework');
  const instruction = str(src.instruction);
  const { value } = await generateValidated({
    stage: 'v2:generateFramework',
    messages: buildFrameworkMessages({ idea, summary, instruction }),
    validate: (raw) => validateFramework(raw),
  });
  return { framework: value };
}

export async function refineFramework(input = {}) {
  const src = isObj(input) ? input : {};
  const idea = requireIdea(src.idea, 'refineFramework');
  const summary = requireSummary(src.summary, 'refineFramework');
  const framework = requireFramework(src.framework, 'refineFramework');
  const instruction = str(src.instruction);
  const { value } = await generateValidated({
    stage: 'v2:refineFramework',
    messages: buildRefineFrameworkMessages({ idea, summary, framework, instruction }),
    validate: (raw) => validateFramework(raw),
  });
  return { framework: value };
}

export async function adviseProgress(input = {}) {
  const src = isObj(input) ? input : {};
  const idea = requireIdea(src.idea, 'adviseProgress');
  const summary = requireSummary(src.summary, 'adviseProgress');
  const framework = requireFramework(src.framework, 'adviseProgress');
  // github 是可选输入：没有就维持旧行为；有就结合代码活动给建议。
  const github = normalizeGithub(src.github);
  const { value } = await generateValidated({
    stage: 'v2:adviseProgress',
    messages: buildAdviceMessages({ idea, summary, framework, github }),
    validate: (raw) => validateAdvice(raw),
  });
  return { advice: value };
}

// ────────────── 8) 想法验证（值不值得做） ──────────────

export async function validateIdea(input = {}) {
  const src = isObj(input) ? input : {};
  const idea = requireIdea(src.idea, 'validateIdea');
  const name = str(src.name);
  const { value } = await generateValidated({
    stage: 'v2:validateIdea',
    messages: buildValidateIdeaMessages({ idea, name }),
    validate: (raw) => validateIdeaAnalysis(raw),
  });
  return { analysis: value };
}

// ────────────── 9) 代码架构设计 / 精修 ──────────────

export async function generateArchitecture(input = {}) {
  const src = isObj(input) ? input : {};
  const idea = requireIdea(src.idea, 'generateArchitecture');
  const summary = requireSummary(src.summary, 'generateArchitecture');
  const framework = requireFramework(src.framework, 'generateArchitecture');
  const instruction = str(src.instruction);
  const { value } = await generateValidated({
    stage: 'v2:generateArchitecture',
    messages: buildArchitectureMessages({ idea, summary, framework, instruction }),
    validate: (raw) => validateArchitecture(raw),
  });
  return { architecture: value };
}

export async function refineArchitecture(input = {}) {
  const src = isObj(input) ? input : {};
  const idea = requireIdea(src.idea, 'refineArchitecture');
  const summary = requireSummary(src.summary, 'refineArchitecture');
  const framework = requireFramework(src.framework, 'refineArchitecture');
  const architecture = requireArchitecture(src.architecture, 'refineArchitecture');
  const instruction = str(src.instruction);
  const { value } = await generateValidated({
    stage: 'v2:refineArchitecture',
    messages: buildRefineArchitectureMessages({ idea, summary, framework, architecture, instruction }),
    validate: (raw) => validateArchitecture(raw),
  });
  return { architecture: value };
}
// ────────────── 11) 导入仓库：结构分析 ──────────────

export async function analyzeRepository(input = {}) {
  const src = isObj(input) ? input : {};
  const tree = arr(src.tree)
    .map((item) => {
      const o = isObj(item) ? item : {};
      return { path: cleanRepoPath(o.path), type: o.type === 'tree' ? 'tree' : 'blob' };
    })
    .filter((item) => item.path);
  if (tree.length === 0) {
    throw new AiError(400, 'analyzeRepository 需要非空的 tree（仓库目录/文件列表）', {
      code: 'AI_REPO_TREE_REQUIRED',
      field: 'tree',
    });
  }
  const repo = str(src.repo);
  const readme = typeof src.readme === 'string' ? src.readme : '';
  const languages = isObj(src.languages) ? src.languages : {};
  const existing = isObj(src.existing) ? src.existing : { modules: [], interfaces: [], tasks: [] };
  const treePaths = tree.map((item) => item.path);

  const { value } = await generateValidated({
    stage: 'v2:analyzeRepository',
    messages: buildAnalyzeRepositoryMessages({ repo, tree, readme, languages, existing }),
    validate: (raw) => validateRepositoryAnalysis(raw, { treePaths }),
  });
  return { analysis: value };
}
