// 四关判据：这是整个产品最核心的机制。
// 每一关的「通关」不是靠人宣布，而是靠一组机器可判的条件。
// 判据不过，下游不许开工——这就是把「流程」变成「状态机」的地方。

import { attributeCommits } from '../git/attribution.mjs';

const FIB = [1, 2, 3, 5, 8, 13];
const VERIFIABLE = ['automated', 'manual'];
const SOURCE_KINDS = ['ci', 'gate', 'manual', 'review'];
const CI_SOURCE_REF = /^(run|commit):\S+$/;

function result(passed, detail, offenders = []) {
  return { passed, detail, offenders };
}

function summarize(ok, total, noun) {
  return ok + '/' + total + ' ' + noun;
}

// 证据来源：一条证据必须能指回一个可核验的事实，而不是一句「测过了」。
// kind 决定来源类型；ci 来源的 ref 必须是 run:/commit: 形式，才能被机器点回去。
function evidenceSourceProblem(e) {
  const src = e.source;
  if (!src || typeof src !== 'object' || Array.isArray(src)) return '缺少 source';
  if (!SOURCE_KINDS.includes(src.kind)) return 'kind 不在 ' + SOURCE_KINDS.join('/') + ' 之内';
  if (typeof src.ref !== 'string' || !src.ref.trim()) return 'ref 为空';
  if (src.kind === 'ci' && !CI_SOURCE_REF.test(src.ref.trim())) return 'CI 来源的 ref 需形如 run:<id> 或 commit:<sha>';
  if (src.url !== undefined && (typeof src.url !== 'string' || !src.url.trim())) return 'url 为空';
  return null;
}

export const CHECKS = [
  // ────────────── 节点一：软件想法 ──────────────
  {
    id: 'N1-1', node: 'node1', title: '每个二级模块有职责说明',
    run(p) {
      const bad = p.l2Modules.filter((m) => !m.responsibility || !m.responsibility.trim());
      return result(bad.length === 0, summarize(p.l2Modules.length - bad.length, p.l2Modules.length, '个模块'), bad.map((m) => m.id));
    },
  },
  {
    id: 'N1-2', node: 'node1', title: '每个二级模块声明了「不做什么」',
    run(p) {
      const bad = p.l2Modules.filter((m) => !Array.isArray(m.outOfScope) || m.outOfScope.length === 0);
      return result(bad.length === 0, summarize(p.l2Modules.length - bad.length, p.l2Modules.length, '个模块'), bad.map((m) => m.id));
    },
  },
  {
    id: 'N1-3', node: 'node1', title: '模块点数是合法档位（1/2/3/5/8/13）',
    run(p) {
      const bad = p.l2Modules.filter((m) => !FIB.includes(m.estimate));
      return result(bad.length === 0, summarize(p.l2Modules.length - bad.length, p.l2Modules.length, '个模块'), bad.map((m) => m.id));
    },
  },
  {
    id: 'N1-4', node: 'node1', title: '每个技术决策有人签字与理由',
    run(p) {
      const bad = p.decisions.filter((d) => !d.decidedBy || !d.rationale);
      return result(bad.length === 0, summarize(p.decisions.length - bad.length, p.decisions.length, '个 ADR'), bad.map((d) => d.id));
    },
  },
  {
    id: 'N1-5', node: 'node1', title: '未回答的澄清问题被显式记录为待确认项',
    run(p) {
      const unanswered = p.clarifications.filter((c) => !c.answered);
      const openFrom = new Set(p.openQuestions.map((o) => o.from));
      const bad = unanswered.filter((c) => !openFrom.has(c.id));
      return result(bad.length === 0, unanswered.length + ' 个未回答，全部进待确认清单', bad.map((c) => c.id));
    },
  },

  // ────────────── 节点二：场景开发说明 ──────────────
  {
    id: 'N2-1', node: 'node2', title: '每条场景都挂在存在的模块上',
    run(p) {
      const bad = p.activeScenarios.filter((s) => !p.moduleIndex.has(s.module));
      return result(bad.length === 0, summarize(p.activeScenarios.length - bad.length, p.activeScenarios.length, '条场景'), bad.map((s) => s.id));
    },
  },
  {
    id: 'N2-2', node: 'node2', title: '每条 P0 场景至少有 1 条可自动验证的标准',
    run(p) {
      const bad = p.p0Scenarios.filter((s) => !(s.then || []).some((a) => a.verifiable === 'automated'));
      return result(bad.length === 0, summarize(p.p0Scenarios.length - bad.length, p.p0Scenarios.length, '条 P0 场景'), bad.map((s) => s.id));
    },
  },
  {
    id: 'N2-3', node: 'node2', title: 'v0.1 范围内每个二级模块都有场景（或人工豁免）',
    run(p) {
      const exempt = new Set(p.exemptions.filter((e) => e.gate === 'N2-3').map((e) => e.module));
      const targets = p.l2Modules.filter((m) => p.v01Modules.has(m.id));
      const covered = new Set(p.activeScenarios.map((s) => s.module));
      const bad = targets.filter((m) => !covered.has(m.id) && !exempt.has(m.id));
      return result(bad.length === 0, summarize(targets.length - bad.length, targets.length, '个在范围内的模块') + (exempt.size ? '（含 ' + exempt.size + ' 个人工豁免）' : ''), bad.map((m) => m.id));
    },
  },
  {
    id: 'N2-4', node: 'node2', title: '每条验收标准都可判定',
    run(p) {
      const bad = p.acceptances.filter((a) => !VERIFIABLE.includes(a.verifiable) || !a.statement);
      return result(bad.length === 0, summarize(p.acceptances.length - bad.length, p.acceptances.length, '条验收标准'), bad.map((a) => a.id));
    },
  },
  {
    id: 'N2-5', node: 'node2', title: 'AI 提案都有人决策（采纳 / 不采纳）',
    run(p) {
      const pending = p.scenarios.filter((s) => s.status === 'pending');
      const decided = p.scenarios.length - pending.length;
      const detail = summarize(decided, p.scenarios.length, '条场景') + '已决策' +
        (pending.length ? '，' + pending.length + ' 条待决策' : '');
      return result(pending.length === 0, detail, pending.map((s) => s.id));
    },
  },

  // ────────────── 节点三：编程接口说明 ──────────────
  {
    id: 'N3-1', node: 'node3', title: '没有游离契约（每个接口都被至少一条场景引用）',
    run(p) {
      const bad = p.contracts.filter((c) => !c.scenarios || c.scenarios.length === 0);
      return result(bad.length === 0, summarize(p.contracts.length - bad.length, p.contracts.length, '个契约'), bad.map((c) => c.id));
    },
  },
  {
    id: 'N3-2', node: 'node3', title: '每条 P0 场景都被至少一个契约承载',
    run(p) {
      const carried = new Set(p.contracts.flatMap((c) => c.scenarios || []));
      const bad = p.p0Scenarios.filter((s) => !carried.has(s.id));
      return result(bad.length === 0, summarize(p.p0Scenarios.length - bad.length, p.p0Scenarios.length, '条 P0 场景'), bad.map((s) => s.id));
    },
  },
  {
    id: 'N3-3', node: 'node3', title: '所有写接口都声明了幂等策略',
    run(p) {
      const writes = p.contracts.filter((c) => ['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.method));
      const bad = writes.filter((c) => c.idempotent !== true);
      return result(bad.length === 0, summarize(writes.length - bad.length, writes.length, '个写接口'), bad.map((c) => c.id));
    },
  },
  {
    id: 'N3-4', node: 'node3', title: '破坏性变更必须留下影响记录',
    run(p) {
      const breaking = p.contracts.filter((c) => c.breaking === true);
      const bad = breaking.filter((c) => !c.breakingNote);
      return result(bad.length === 0, breaking.length + ' 个破坏性变更，全部有影响记录', bad.map((c) => c.id));
    },
  },

  // ────────────── 节点四：开发进度管控 ──────────────
  {
    id: 'N4-1', node: 'node4', title: 'P0 验收标准全部被证据覆盖',
    run(p) {
      const covered = new Set(p.evidence.flatMap((e) => e.accepts || []));
      const p0Ac = p.acceptances.filter((a) => a.priority === 'P0');
      const bad = p0Ac.filter((a) => !covered.has(a.id));
      return result(bad.length === 0, summarize(p0Ac.length - bad.length, p0Ac.length, '条 P0 验收标准'), bad.map((a) => a.id));
    },
  },
  {
    id: 'N4-2', node: 'node4', title: '已合并/已验证的任务都有证据',
    run(p) {
      const done = p.tasks.filter((t) => ['merged', 'verified', 'done'].includes(t.state));
      const withEv = new Set(p.evidence.map((e) => e.task));
      const bad = done.filter((t) => !withEv.has(t.id));
      return result(bad.length === 0, summarize(done.length - bad.length, done.length, '个已完成任务'), bad.map((t) => t.id));
    },
  },
  {
    id: 'N4-3', node: 'node4', title: '提交归因率 ≥ 95%（匹配不到就进孤儿队列，不许猜）',
    run(p) {
      const a = attributeCommits(p);
      return result(a.rate >= 0.95, (a.rate * 100).toFixed(1) + '%（' + a.attributed + '/' + a.total + '），孤儿 ' + a.orphaned + ' 个', a.orphans.map((o) => o.sha));
    },
  },
  {
    id: 'N4-4', node: 'node4', title: '阻塞任务必须有对应决策记录',
    run(p) {
      const blocked = p.tasks.filter((t) => t.state === 'blocked');
      const decided = new Set((p.seed.node4.blockedDecisions || []).map((d) => d.task));
      const bad = blocked.filter((t) => !decided.has(t.id));
      return result(bad.length === 0, summarize(blocked.length - bad.length, blocked.length, '个阻塞任务'), bad.map((t) => t.id));
    },
  },
  {
    id: 'N4-5', node: 'node4', title: '每条证据都有可核验来源',
    run(p) {
      const issues = p.evidence
        .map((e) => ({ id: e.id, problem: evidenceSourceProblem(e) }))
        .filter((x) => x.problem);
      const detail = summarize(p.evidence.length - issues.length, p.evidence.length, '条证据') +
        '有可核验来源（kind: ' + SOURCE_KINDS.join('/') + '）' +
        (issues.length ? '；' + issues.slice(0, 3).map((x) => x.id + ' ' + x.problem).join('，') + (issues.length > 3 ? ' 等' : '') : '');
      return result(issues.length === 0, detail, issues.map((x) => x.id));
    },
  },
];

const NODE_KEYS = ['node1', 'node2', 'node3', 'node4'];

export function runGates(project) {
  const out = {};
  for (const key of NODE_KEYS) {
    const checks = CHECKS.filter((c) => c.node === key).map((c) => {
      const r = c.run(project);
      return { id: c.id, title: c.title, passed: r.passed, detail: r.detail, offenders: r.offenders };
    });
    const passed = checks.filter((c) => c.passed).length;
    out[key] = {
      checks,
      passed,
      total: checks.length,
      ok: passed === checks.length,
      failed: checks.filter((c) => !c.passed).map((c) => c.id),
    };
  }
  return out;
}
