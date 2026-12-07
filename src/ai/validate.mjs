// AI 输出的规范化与校验。
// 生成层最容易犯的错不是「写得不好」，而是「看起来像 JSON、实际上过不了判据」。
// 所以这里做两层校验：
//   1) 结构与语义：ID 规范与唯一、引用存在、字段非空、数量区间；
//   2) 直接复用四关判据（src/gates/index.mjs）：节点一~三必须真的 ok。
// 判据是唯一标准，AI 层不重写一套自己的标准——否则两套标准迟早漂移。

import { runGates } from '../gates/index.mjs';
import { makeProject } from '../spec/model.mjs';

export const FIB_ESTIMATES = Object.freeze([1, 2, 3, 5, 8, 13]);

export const LIMITS = Object.freeze({
  clarifications: [3, 20],
  modules: [3, 30],
  l2Modules: [2, 20],
  decisions: [1, 10],
  scenarios: [3, 40],
  thenPerScenario: [1, 5],
  givenPerScenario: [1, 10],
  whenPerScenario: [1, 10],
  contracts: [2, 40],
});

const ID_PATTERN = Object.freeze({
  clarification: /^Q\d+$/,
  module: /^MOD-\d+$/,
  decision: /^ADR-\d+$/,
  question: /^OQ-\d+$/,
  scenario: /^SC-\d+$/,
  acceptance: /^AC-\d+$/,
  contract: /^API-\d+$/,
});

const RISKS = new Set(['low', 'medium', 'high']);
const PRIORITIES = new Set(['P0', 'P1', 'P2']);
const KINDS = new Set(['happy', 'edge', 'error']);

export const SCENARIO_ORIGINS = Object.freeze(['derived', 'ai']);
export const SCENARIO_STATUSES = Object.freeze(['pending', 'accepted', 'rejected']);
const ORIGINS = new Set(SCENARIO_ORIGINS);
const DECISION_STATUSES = new Set(SCENARIO_STATUSES);
const VERIFIABLES = new Set(['automated', 'manual']);
const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const METHODS = new Set(['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'EMIT']);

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

function pad2(n) {
  return String(n).padStart(2, '0');
}

/** 本地时区 ISO 字符串（带 +08:00 这样的偏移），与 data/seed-*.json 的写法一致。 */
export function nowIso(date = new Date()) {
  const off = -date.getTimezoneOffset();
  const sign = off >= 0 ? '+' : '-';
  const abs = Math.abs(off);
  return date.getFullYear() + '-' + pad2(date.getMonth() + 1) + '-' + pad2(date.getDate()) +
    'T' + pad2(date.getHours()) + ':' + pad2(date.getMinutes()) + ':' + pad2(date.getSeconds()) +
    sign + pad2(Math.floor(abs / 60)) + ':' + pad2(abs % 60);
}

function dedupe(list) {
  return [...new Set(list)];
}

function rangeErrors(errors, label, list, tuple) {
  const min = tuple[0];
  const max = tuple[1];
  if (list.length < min || list.length > max) {
    errors.push(label + ': 数量为 ' + list.length + '，要求 ' + min + '~' + max);
  }
}

function idErrors(errors, label, items, pattern) {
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

function isoErrors(errors, label, value) {
  const s = str(value);
  if (!s) {
    errors.push(label + ': 不能为空');
    return;
  }
  if (Number.isNaN(Date.parse(s))) errors.push(label + ': 不是合法时间（' + s + '）');
}

export function emptyNode4() {
  return { tasks: [], commits: [], evidence: [], blockedDecisions: [], manualLinks: [] };
}

export function emptyNode2() {
  return { scenarios: [], questions: [], exemptions: [], rejectedCandidates: [] };
}

export function emptyNode3() {
  return { contracts: [] };
}

/** 单关校验用的最小种子：缺的关卡补空数组，保证 makeProject/runGates 能跑。 */
export function partialSeed({ node1, node2, node3, now = nowIso() }) {
  return {
    schemaVersion: 1,
    project: {
      id: 'prj_validate',
      name: 'validate',
      release: (node1 && node1.mvpSlice && node1.mvpSlice.version) || 'v0.1',
      generatedAt: now,
      note: '内部校验用种子',
    },
    node1,
    node2: node2 || emptyNode2(),
    node3: node3 || emptyNode3(),
    node4: emptyNode4(),
  };
}

function gateErrors(seed, keys, options = {}) {
  const ignore = new Set(options.ignore || []);
  const gates = runGates(makeProject(seed));
  const out = [];
  for (const key of keys) {
    for (const check of gates[key].checks) {
      if (check.passed || ignore.has(check.id)) continue;
      out.push(check.id + '「' + check.title + '」未通过：' + check.detail +
        (check.offenders.length ? '；涉及 ' + check.offenders.join(', ') : ''));
    }
  }
  return out;
}

// ────────────── 节点一 ──────────────

export function normalizeNode1(raw, options = {}) {
  const src = isObj(raw) ? raw : {};
  const now = options.now || nowIso();

  const clarifications = arr(src.clarifications).map((c, i) => {
    const o = isObj(c) ? c : {};
    return {
      id: str(o.id),
      q: str(o.q),
      a: str(o.a),
      answered: o.answered === true,
    };
  });

  const modules = arr(src.modules).map((m) => {
    const o = isObj(m) ? m : {};
    const module = {
      id: str(o.id),
      level: num(o.level),
      name: str(o.name),
      responsibility: str(o.responsibility),
      inScope: arr(o.inScope).map(str).filter(Boolean),
      outOfScope: arr(o.outOfScope).map(str).filter(Boolean),
      estimate: num(o.estimate),
      risk: RISKS.has(str(o.risk)) ? str(o.risk) : 'medium',
      depend: arr(o.depend).map(str).filter(Boolean),
    };
    if (str(o.parent)) module.parent = str(o.parent);
    return module;
  });

  const decisions = arr(src.decisions).map((d) => {
    const o = isObj(d) ? d : {};
    return {
      id: str(o.id),
      question: str(o.question),
      chosen: str(o.chosen),
      alternatives: arr(o.alternatives).map(str).filter(Boolean),
      rationale: str(o.rationale),
      // AI 不许冒充真人签字：没写就显式标注待确认，而不是留空。
      decidedBy: str(o.decidedBy) || 'AI 初稿 · 待确认',
      at: str(o.at) || now,
    };
  });

  const mvRaw = isObj(src.mvpSlice) ? src.mvpSlice : {};
  const mvpSlice = {
    version: str(mvRaw.version) || 'v0.1',
    included: arr(mvRaw.included).map(str).filter(Boolean),
    deferred: arr(mvRaw.deferred)
      .map((d) => {
        if (!isObj(d)) return null;
        return { module: str(d.module), to: str(d.to) || 'v0.2', reason: str(d.reason) };
      })
      .filter(Boolean),
    rejectedCandidates: arr(mvRaw.rejectedCandidates)
      .map((d) => {
        if (!isObj(d)) return null;
        return { idea: str(d.idea), reason: str(d.reason) };
      })
      .filter(Boolean),
  };

  const openQuestions = arr(src.openQuestions).map((q) => {
    const o = isObj(q) ? q : {};
    return {
      id: str(o.id),
      from: str(o.from),
      question: str(o.question),
      impact: str(o.impact),
      status: str(o.status) || 'open',
    };
  });

  // 关键的一步：N1-5 不靠模型自觉。未回答的澄清问题由代码强制映射进 openQuestions。
  const fromSet = new Set(openQuestions.map((q) => q.from));
  const usedIds = new Set(openQuestions.map((q) => q.id));
  let seq = openQuestions.length;
  for (const c of clarifications) {
    if (c.answered || !c.id || fromSet.has(c.id)) continue;
    let id = '';
    do {
      seq += 1;
      id = 'OQ-' + seq;
    } while (usedIds.has(id));
    usedIds.add(id);
    fromSet.add(c.id);
    openQuestions.push({
      id,
      from: c.id,
      question: c.q || '未回答的澄清问题',
      impact: 'AI 初稿未能回答，需人工确认后回填',
      status: 'open',
    });
  }

  return {
    idea: str(options.idea) || str(src.idea),
    clarifications,
    modules,
    decisions,
    mvpSlice,
    openQuestions,
  };
}

export function validateNode1(raw, options = {}) {
  const node1 = normalizeNode1(raw, options);
  const errors = [];

  if (!node1.idea) errors.push('node1.idea: 不能为空');

  rangeErrors(errors, 'node1.clarifications', node1.clarifications, LIMITS.clarifications);
  idErrors(errors, 'node1.clarifications', node1.clarifications, ID_PATTERN.clarification);
  node1.clarifications.forEach((c, i) => {
    if (!c.q) errors.push('node1.clarifications[' + i + '].q: 不能为空');
  });

  rangeErrors(errors, 'node1.modules', node1.modules, LIMITS.modules);
  idErrors(errors, 'node1.modules', node1.modules, ID_PATTERN.module);

  const moduleIds = new Set(node1.modules.map((m) => m.id).filter(Boolean));
  const level1 = node1.modules.filter((m) => m.level === 1);
  const level2 = node1.modules.filter((m) => m.level === 2);
  if (level1.length === 0) errors.push('node1.modules: 至少需要 1 个一级模块');
  if (level2.length < LIMITS.l2Modules[0] || level2.length > LIMITS.l2Modules[1]) {
    errors.push('node1.modules: 二级模块数量为 ' + level2.length + '，要求 ' + LIMITS.l2Modules[0] + '~' + LIMITS.l2Modules[1]);
  }

  node1.modules.forEach((m, i) => {
    if (!m.name) errors.push('node1.modules[' + i + '].name: 不能为空');
    if (m.level !== 1 && m.level !== 2) errors.push('node1.modules[' + i + '].level: 必须是 1 或 2（当前 ' + String(m.level) + '）');
    if (!m.responsibility) errors.push('node1.modules[' + i + '].responsibility: 不能为空');
    for (const dep of m.depend) {
      if (!moduleIds.has(dep)) errors.push('node1.modules[' + i + '].depend: 指向不存在的模块 ' + dep);
    }
    if (m.level === 2) {
      if (!FIB_ESTIMATES.includes(m.estimate)) {
        errors.push('node1.modules[' + i + '].estimate: 必须是 1/2/3/5/8/13（当前 ' + String(m.estimate) + '）');
      }
      if (m.outOfScope.length === 0) errors.push('node1.modules[' + i + '].outOfScope: 至少 1 条「不做什么」');
      if (!m.parent) {
        errors.push('node1.modules[' + i + '].parent: 二级模块必须挂在一级模块下');
      } else if (!moduleIds.has(m.parent)) {
        errors.push('node1.modules[' + i + '].parent: 指向不存在的模块 ' + m.parent);
      } else {
        const parent = node1.modules.find((x) => x.id === m.parent);
        if (parent && parent.level !== 1) errors.push('node1.modules[' + i + '].parent: 父模块必须是 level 1（' + m.parent + '）');
      }
    } else if (m.level === 1 && m.parent) {
      errors.push('node1.modules[' + i + '].parent: 一级模块不应有 parent');
    }
  });

  rangeErrors(errors, 'node1.decisions', node1.decisions, LIMITS.decisions);
  idErrors(errors, 'node1.decisions', node1.decisions, ID_PATTERN.decision);
  node1.decisions.forEach((d, i) => {
    if (!d.question) errors.push('node1.decisions[' + i + '].question: 不能为空');
    if (!d.chosen) errors.push('node1.decisions[' + i + '].chosen: 不能为空');
    if (!d.rationale) errors.push('node1.decisions[' + i + '].rationale: 不能为空');
    if (!d.decidedBy) errors.push('node1.decisions[' + i + '].decidedBy: 不能为空（AI 初稿写「AI 初稿 · 待确认」）');
    isoErrors(errors, 'node1.decisions[' + i + '].at', d.at);
  });

  if (node1.mvpSlice.included.length === 0) {
    errors.push('node1.mvpSlice.included: 至少包含 1 个二级模块');
  }
  for (const id of node1.mvpSlice.included) {
    if (!moduleIds.has(id)) {
      errors.push('node1.mvpSlice.included: 指向不存在的模块 ' + id);
      continue;
    }
    const m = node1.modules.find((x) => x.id === id);
    if (m && m.level !== 2) errors.push('node1.mvpSlice.included: 只能包含二级模块（' + id + '）');
  }

  idErrors(errors, 'node1.openQuestions', node1.openQuestions, ID_PATTERN.question);
  const clarificationIds = new Set(node1.clarifications.map((c) => c.id).filter(Boolean));
  node1.openQuestions.forEach((q, i) => {
    if (!q.from) errors.push('node1.openQuestions[' + i + '].from: 不能为空');
    else if (!clarificationIds.has(q.from)) errors.push('node1.openQuestions[' + i + '].from: 指向不存在的澄清问题 ' + q.from);
    if (!q.question) errors.push('node1.openQuestions[' + i + '].question: 不能为空');
    if (q.status !== 'open' && q.status !== 'resolved') errors.push('node1.openQuestions[' + i + '].status: 只能是 open 或 resolved');
  });
  for (const c of node1.clarifications) {
    if (c.answered) continue;
    if (!node1.openQuestions.some((q) => q.from === c.id)) {
      errors.push('node1.openQuestions: 未回答的澄清问题 ' + c.id + ' 没有进入待确认清单');
    }
  }

  errors.push(...gateErrors(partialSeed({ node1 }), ['node1']));
  return { node: node1, errors: dedupe(errors) };
}

// ────────────── 节点二 ──────────────

export function normalizeNode2(raw, node1, options = {}) {
  const src = isObj(raw) ? raw : {};
  const now = options.now || nowIso();
  const n1 = isObj(node1) ? node1 : {};

  const scenarios = arr(src.scenarios).map((s) => {
    const o = isObj(s) ? s : {};
    const scenario = {
      id: str(o.id),
      module: str(o.module),
      title: str(o.title),
      kind: str(o.kind).toLowerCase(),
      priority: str(o.priority).toUpperCase(),
      source: str(o.source) || 'generated',
      // 提案 + 决策：老数据没有这两个字段时保持兼容（derived / accepted）；AI 新输出一律 pending。
      origin: str(o.origin).toLowerCase() || 'derived',
      status: str(o.status).toLowerCase() || 'accepted',
      rationale: str(o.rationale),
      given: arr(o.given).map(str).filter(Boolean),
      when: arr(o.when).map(str).filter(Boolean),
      then: arr(o.then).map((a) => {
        const ao = isObj(a) ? a : {};
        return {
          id: str(ao.id),
          statement: str(ao.statement),
          verifiable: str(ao.verifiable).toLowerCase(),
        };
      }),
    };
    if (o.silent === true) scenario.silent = true;
    if (str(o.silentReason)) scenario.silentReason = str(o.silentReason);
    if (str(o.milestone)) scenario.milestone = str(o.milestone);
    return scenario;
  });

  const exemptions = arr(src.exemptions).map((e) => {
    const o = isObj(e) ? e : {};
    return {
      module: str(o.module),
      gate: str(o.gate) || 'N2-3',
      reason: str(o.reason),
      confirmedBy: str(o.confirmedBy),
      at: str(o.at) || now,
    };
  });

  // 缺失场景的模块自动补 N2-3 豁免：
  // 宁可留下一条「待补」的显式记录，也不让节点二静默悬空。签字人固定标成 AI 初稿。
  const included = new Set(arr(n1.mvpSlice && n1.mvpSlice.included).map(str).filter(Boolean));
  const covered = new Set(scenarios.filter((s) => s.status !== 'rejected').map((s) => s.module).filter(Boolean));
  const exempt = new Set(exemptions.filter((e) => e.gate === 'N2-3').map((e) => e.module));
  for (const m of arr(n1.modules)) {
    if (m.level !== 2 || !included.has(m.id)) continue;
    if (covered.has(m.id) || exempt.has(m.id)) continue;
    exemptions.push({
      module: m.id,
      gate: 'N2-3',
      reason: 'AI 初稿待补：节点二未为「' + (m.name || m.id) + '」生成场景，先登记豁免，待人工补场景或签字确认',
      confirmedBy: 'AI 初稿 · 待签字',
      at: now,
    });
    exempt.add(m.id);
  }

  const questions = arr(src.questions).map((q, i) => {
    const o = isObj(q) ? q : {};
    return {
      id: str(o.id) || 'Q' + (i + 1),
      question: str(o.question),
      why: str(o.why),
      options: arr(o.options).map(str).filter(Boolean),
      answer: str(o.answer),
    };
  });

  const rejectedCandidates = arr(src.rejectedCandidates)
    .map((r) => {
      if (!isObj(r)) return null;
      return { candidate: str(r.candidate), reason: str(r.reason) };
    })
    .filter(Boolean);

  return { scenarios, questions, exemptions, rejectedCandidates };
}

export function validateNode2(raw, node1, options = {}) {
  const n1 = normalizeNode1(node1 || {});
  const node2 = normalizeNode2(raw, n1, options);
  const errors = [];

  const moduleIds = new Set(n1.modules.map((m) => m.id).filter(Boolean));
  const scenarios = node2.scenarios;
  const rawScenarios = arr(isObj(raw) ? raw.scenarios : []);
  // 「不采纳」的场景保留可审计，但不参与 P0 验收与覆盖要求（与 N2-2/N2-3 判据一致）。
  const activeScenarios = scenarios.filter((s) => s.status !== 'rejected');

  rangeErrors(errors, 'node2.scenarios', scenarios, LIMITS.scenarios);
  idErrors(errors, 'node2.scenarios', scenarios, ID_PATTERN.scenario);

  const acSeen = new Set();
  scenarios.forEach((s, i) => {
    const at = 'node2.scenarios[' + i + ']';
    if (!s.module) errors.push(at + '.module: 不能为空');
    else if (!moduleIds.has(s.module)) errors.push(at + '.module: 指向不存在的模块 ' + s.module);
    if (!s.title) errors.push(at + '.title: 不能为空');
    if (!KINDS.has(s.kind)) errors.push(at + '.kind: 只能是 happy/edge/error（当前 ' + (s.kind || '空') + '）');
    if (!PRIORITIES.has(s.priority)) errors.push(at + '.priority: 只能是 P0/P1/P2（当前 ' + (s.priority || '空') + '）');
    if (!ORIGINS.has(s.origin)) errors.push(at + '.origin: 只能是 derived 或 ai（当前 ' + (s.origin || '空') + '）');
    if (!DECISION_STATUSES.has(s.status)) errors.push(at + '.status: 只能是 pending/accepted/rejected（当前 ' + (s.status || '空') + '）');

    const rawScenario = isObj(rawScenarios[i]) ? rawScenarios[i] : {};
    const isLegacy = !isObj(rawScenarios[i]) || (!('origin' in rawScenario) && !('status' in rawScenario));
    if (options.requireProposalFields && isLegacy) {
      errors.push(at + ': AI 场景必须标注 origin（derived/ai）与 status（pending/accepted/rejected）');
    }
    if (!s.rationale && (!isLegacy || options.requireRationale || options.requireProposalFields)) {
      errors.push(at + '.rationale: 不能为空（用产品语言说明这条场景为什么重要、不做有什么风险）');
    }

    rangeErrors(errors, at + '.given', s.given, LIMITS.givenPerScenario);
    rangeErrors(errors, at + '.when', s.when, LIMITS.whenPerScenario);
    rangeErrors(errors, at + '.then', s.then, LIMITS.thenPerScenario);
    if (s.silent && !s.silentReason) errors.push(at + '.silentReason: 沉默场景必须说明为什么容易被漏掉');

    s.then.forEach((a, j) => {
      const aat = at + '.then[' + j + ']';
      if (!a.id) errors.push(aat + '.id: 不能为空');
      else if (!ID_PATTERN.acceptance.test(a.id)) errors.push(aat + '.id: 不符合规范（' + a.id + '）');
      if (a.id && acSeen.has(a.id)) errors.push(aat + '.id: 全局重复（' + a.id + '）');
      if (a.id) acSeen.add(a.id);
      if (!a.statement) errors.push(aat + '.statement: 不能为空');
      if (!VERIFIABLES.has(a.verifiable)) errors.push(aat + '.verifiable: 只能是 automated 或 manual（当前 ' + (a.verifiable || '空') + '）');
    });

    if (s.priority === 'P0' && s.status !== 'rejected' && !s.then.some((a) => a.verifiable === 'automated')) {
      errors.push(at + ': P0 场景至少需要 1 条 automated 验收标准');
    }
  });

  if (!activeScenarios.some((s) => s.priority === 'P0')) {
    errors.push('node2.scenarios: 至少需要 1 条 P0 场景（不采纳的不算）');
  }

  // 「AI 补充用户没描述到的场景」是产品核心，不是可选项：
  // AI 提案里 origin='ai' 的数量必须 >= max(3, 场景数×20%)，否则视为 AI 偷懒，带错误重试。
  if (options.requireAiScenarios) {
    const total = scenarios.length;
    const aiCount = scenarios.filter((s) => s.origin === 'ai').length;
    const required = Math.min(total, Math.max(3, Math.ceil(total * 0.2)));
    if (total > 0 && aiCount < required) {
      errors.push("node2.scenarios: 缺少 AI 补充场景：origin='ai' 只有 " + aiCount + ' 条，至少需要 ' +
        required + ' 条（max(3, 场景数×20%)）。请补充用户没描述到、但真实会发生的场景，并说明为什么是补充。');
    }
  }

  const exemptionModules = new Set();
  node2.exemptions.forEach((e, i) => {
    if (e.gate !== 'N2-3') errors.push('node2.exemptions[' + i + '].gate: 只支持 N2-3（当前 ' + e.gate + '）');
    if (!e.module) errors.push('node2.exemptions[' + i + '].module: 不能为空');
    else if (!moduleIds.has(e.module)) errors.push('node2.exemptions[' + i + '].module: 指向不存在的模块 ' + e.module);
    if (!e.reason) errors.push('node2.exemptions[' + i + '].reason: 不能为空');
    if (!e.confirmedBy) errors.push('node2.exemptions[' + i + '].confirmedBy: 不能为空');
    isoErrors(errors, 'node2.exemptions[' + i + '].at', e.at);
    if (e.module && e.gate === 'N2-3') exemptionModules.add(e.module);
  });

  node2.rejectedCandidates.forEach((r, i) => {
    if (!r.candidate) errors.push('node2.rejectedCandidates[' + i + '].candidate: 不能为空');
    if (!r.reason) errors.push('node2.rejectedCandidates[' + i + '].reason: 不能为空');
  });

  // 需要用户拍板的产品问题（可选，老数据没有就保持空数组）。
  const questionIds = new Set();
  node2.questions.forEach((q, i) => {
    const at = 'node2.questions[' + i + ']';
    if (!q.id) errors.push(at + '.id: 不能为空');
    else if (!ID_PATTERN.clarification.test(q.id)) errors.push(at + '.id: 不符合规范（' + q.id + '，例如 Q1）');
    if (q.id && questionIds.has(q.id)) errors.push(at + '.id: 重复（' + q.id + '）');
    if (q.id) questionIds.add(q.id);
    if (!q.question) errors.push(at + '.question: 不能为空');
    if (q.answer !== '' && typeof q.answer !== 'string') errors.push(at + '.answer: 必须是字符串（初始为空）');
  });
  if (node2.questions.length > 0 && (node2.questions.length < 2 || node2.questions.length > 5)) {
    errors.push('node2.questions: 数量为 ' + node2.questions.length + '，要求 2~5 条');
  }
  if (options.requireQuestions && node2.questions.length < 2) {
    errors.push('node2.questions: AI 产出至少需要 2 条需要用户拍板的问题');
  }

  // N2-5「AI 提案都有人决策」：AI 阶段的输出本来就是 pending，这一条由「人决策」动作关闭，
  // 所以不在 AI 校验里当成失败；assembleProject 会对 pending 提案单独放行。
  errors.push(...gateErrors(partialSeed({ node1: n1, node2 }), ['node2'], { ignore: ['N2-5'] }));
  return { node: node2, errors: dedupe(errors) };
}

// ────────────── 节点三 ──────────────

export function normalizeNode3(raw) {
  const src = isObj(raw) ? raw : {};
  const contracts = arr(src.contracts).map((c) => {
    const o = isObj(c) ? c : {};
    const contract = {
      id: str(o.id),
      method: str(o.method).toUpperCase(),
      path: str(o.path),
      module: str(o.module),
      version: str(o.version),
      scenarios: arr(o.scenarios).map(str).filter(Boolean),
      idempotent: o.idempotent === true,
      errors: arr(o.errors).map(str).filter(Boolean),
      breaking: o.breaking === true,
      note: str(o.note),
    };
    if (str(o.breakingNote)) contract.breakingNote = str(o.breakingNote);
    if (str(o.kind)) contract.kind = str(o.kind);
    return contract;
  });
  return { contracts };
}

export function validateNode3(raw, node1, node2, options = {}) {
  const n1 = normalizeNode1(node1 || {});
  const n2 = normalizeNode2(node2 || {}, n1, options);
  const node3 = normalizeNode3(raw);
  const errors = [];

  const moduleIds = new Set(n1.modules.map((m) => m.id).filter(Boolean));
  const scenarioIds = new Set(n2.scenarios.map((s) => s.id).filter(Boolean));
  const contracts = node3.contracts;

  rangeErrors(errors, 'node3.contracts', contracts, LIMITS.contracts);
  idErrors(errors, 'node3.contracts', contracts, ID_PATTERN.contract);

  contracts.forEach((c, i) => {
    const at = 'node3.contracts[' + i + ']';
    if (!METHODS.has(c.method)) errors.push(at + '.method: 不支持的 method（' + (c.method || '空') + '）');
    if (!c.path) errors.push(at + '.path: 不能为空');
    if (!c.module) errors.push(at + '.module: 不能为空');
    else if (!moduleIds.has(c.module)) errors.push(at + '.module: 指向不存在的模块 ' + c.module);
    if (!c.version) errors.push(at + '.version: 不能为空');
    if (!c.note) errors.push(at + '.note: 不能为空（写清职责与幂等键）');
    if (c.scenarios.length === 0) errors.push(at + '.scenarios: 至少引用 1 条场景');
    c.scenarios.forEach((sid, j) => {
      if (!scenarioIds.has(sid)) errors.push(at + '.scenarios[' + j + ']: 指向不存在的场景 ' + sid);
    });
    if (WRITE_METHODS.has(c.method) && c.idempotent !== true) {
      errors.push(at + '.idempotent: ' + c.method + ' 写接口必须为 true');
    }
    if (c.breaking === true && !c.breakingNote) {
      errors.push(at + '.breakingNote: breaking=true 时必须说明改了什么、谁受影响');
    }
  });

  // N3-2 的根：每条 P0 场景都必须被某个契约承载。
  const carried = new Set(contracts.flatMap((c) => c.scenarios));
  const uncovered = n2.scenarios.filter((s) => s.priority === 'P0' && !carried.has(s.id)).map((s) => s.id);
  if (uncovered.length) {
    errors.push('node3.contracts: 以下 P0 场景没有被任何契约承载：' + uncovered.join(', '));
  }

  errors.push(...gateErrors(partialSeed({ node1: n1, node2: n2, node3 }), ['node3']));
  return { node: node3, errors: dedupe(errors) };
}
// ────────────── 节点四（只做结构合法；N4 判据依赖证据，不在精修阶段判定） ──────────────

export const TASK_STATES = Object.freeze([
  'planned', 'ready', 'in_progress', 'in_review', 'verified', 'merged', 'done', 'blocked', 'aborted',
]);

const TASK_STATES_SET = new Set(TASK_STATES);

function cloneJson(value) {
  if (value === undefined) return value;
  return JSON.parse(JSON.stringify(value));
}

function normalizeTask(raw) {
  const base = isObj(raw) ? cloneJson(raw) : {};
  base.id = str(base.id);
  base.module = str(base.module);
  base.title = str(base.title);
  base.est = num(base.est != null ? base.est : base.estimate);
  base.risk = str(base.risk).toLowerCase();
  base.state = str(base.state).toLowerCase();
  base.scope = arr(base.scope).map(str).filter(Boolean);
  base.contractIds = arr(base.contractIds).map(str).filter(Boolean);
  base.dependsOn = arr(base.dependsOn).map(str).filter(Boolean);
  return base;
}

/**
 * 节点四规范化：tasks 按任务模型整理；commits/evidence/blockedDecisions/manualLinks
 * 属于「事实」，一律原样保留（只深拷贝，不加工）——精修只发生在任务清单上。
 */
export function normalizeNode4(raw) {
  const src = isObj(raw) ? raw : {};
  return {
    tasks: arr(src.tasks).map(normalizeTask),
    commits: cloneJson(arr(src.commits)),
    evidence: cloneJson(arr(src.evidence)),
    blockedDecisions: cloneJson(arr(src.blockedDecisions)),
    manualLinks: cloneJson(arr(src.manualLinks)),
  };
}

/**
 * 节点四结构校验（不跑 N4 判据：证据覆盖/归因率是「事实」不是「格式」）。
 * @param raw 待校验的 node4（任务清单 + 事实数组）
 * @param node1 基准版节点一（校验任务挂靠的模块）
 * @param node3 可选：基准版节点三（校验任务引用的契约）
 */
export function validateNode4(raw, node1, node3) {
  const n1 = normalizeNode1(node1 || {});
  const node4 = normalizeNode4(raw);
  const n3 = isObj(node3) ? normalizeNode3(node3) : null;
  const errors = [];

  const moduleIds = new Set(n1.modules.map((m) => m.id).filter(Boolean));
  const contractIds = new Set(n3 ? n3.contracts.map((c) => c.id).filter(Boolean) : []);
  const tasks = node4.tasks;

  if (tasks.length < 1 || tasks.length > 80) {
    errors.push('node4.tasks: 数量为 ' + tasks.length + '，要求 1~80');
  }
  idErrors(errors, 'node4.tasks', tasks, /^T-\d+$/);

  const taskIds = new Set(tasks.map((t) => t.id).filter(Boolean));
  tasks.forEach((t, i) => {
    const at = 'node4.tasks[' + i + ']' + (t.id ? '（' + t.id + '）' : '');
    if (!t.title) errors.push(at + '.title: 不能为空');
    if (!t.module) {
      errors.push(at + '.module: 不能为空（跨模块的工程/CI 任务用「—」）');
    } else if (t.module !== '—' && !moduleIds.has(t.module)) {
      errors.push(at + '.module: 指向不存在的模块 ' + t.module);
    }
    if (!FIB_ESTIMATES.includes(t.est)) {
      errors.push(at + '.est: 必须是 1/2/3/5/8/13（当前 ' + String(t.est) + '）');
    }
    if (!RISKS.has(t.risk)) {
      errors.push(at + '.risk: 只能是 low/medium/high（当前 ' + (t.risk || '空') + '）');
    }
    if (!TASK_STATES_SET.has(t.state)) {
      errors.push(at + '.state: 只能是 ' + TASK_STATES.join('/') + '（当前 ' + (t.state || '空') + '）');
    }
    for (const dep of t.dependsOn) {
      if (!taskIds.has(dep)) errors.push(at + '.dependsOn: 指向不存在的任务 ' + dep);
    }
    for (const cid of t.contractIds) {
      if (!n3) continue;
      if (!contractIds.has(cid)) errors.push(at + '.contractIds: 指向不存在的契约 ' + cid);
    }
  });

  // 保留的事实数组不能指向已被删除/改名的任务，否则 report 的引用完整性会悬空。
  node4.evidence.forEach((e, i) => {
    const task = str(e && e.task);
    if (!task) errors.push('node4.evidence[' + i + '].task: 不能为空');
    else if (!taskIds.has(task)) errors.push('node4.evidence[' + i + '].task: 指向不存在的任务 ' + task);
  });
  node4.blockedDecisions.forEach((d, i) => {
    const task = str(d && d.task);
    if (!task) errors.push('node4.blockedDecisions[' + i + '].task: 不能为空');
    else if (!taskIds.has(task)) errors.push('node4.blockedDecisions[' + i + '].task: 指向不存在的任务 ' + task);
  });
  node4.manualLinks.forEach((l, i) => {
    const task = str(l && l.task);
    if (!task) errors.push('node4.manualLinks[' + i + '].task: 不能为空');
    else if (!taskIds.has(task)) errors.push('node4.manualLinks[' + i + '].task: 指向不存在的任务 ' + task);
  });

  return { node: node4, errors: dedupe(errors) };
}

