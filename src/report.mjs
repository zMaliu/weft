// 把四关判据、进度、归因、风险拼成一份可读报告。
// CLI 和 HTTP 都只消费这一份结构，保证「终端看到的」和「网页看到的」永远一致。

import { STAGES, makeProject, checkReferences } from './spec/model.mjs';
import { runGates } from './gates/index.mjs';
import { computeProgress, computeRisks } from './progress.mjs';
import { attributeCommits } from './git/attribution.mjs';

export function buildReport(seed) {
  const project = makeProject(seed);
  const gates = runGates(project);
  const progress = computeProgress(project);
  const attribution = attributeCommits(project);
  const risks = computeRisks(project, progress);
  const integrity = checkReferences(project);

  const stages = STAGES.map((s) => {
    const g = gates[s.key];
    return {
      key: s.key, order: s.order, name: s.name, en: s.en,
      question: s.question, input: s.input, action: s.action,
      output: s.output, handoff: s.handoff, owner: s.owner,
      passed: g.passed, total: g.total, ok: g.ok, failed: g.failed,
      checks: g.checks,
    };
  });

  // 下游未开锁：上一关没过，下面的判据即使通过也只是「纸面通过」。
  for (let i = 1; i < stages.length; i += 1) {
    stages[i].locked = stages.slice(0, i).some((s) => !s.ok);
  }
  stages[0].locked = false;

  const current = stages.find((s) => !s.ok);
  const doneCount = stages.filter((s) => s.ok).length;
  const gatesOk = doneCount === stages.length;
  const integrityOk = integrity.length === 0;

  return {
    project: project.project,
    stages,
    currentNode: current ? current.key : null,
    currentNodeName: current ? current.name : '全部通过，可交付',
    gatesDone: doneCount,
    gatesTotal: stages.length,
    // 门禁总判定：四关 + 图谱完整性。图谱有悬空引用时，四关的「通过」不算数。
    check: {
      ok: gatesOk && integrityOk,
      gatesOk,
      integrityOk,
      currentStage: current ? current.key : null,
      failedChecks: stages.flatMap((s) => s.checks.filter((c) => !c.passed).map((c) => ({ stage: s.name, ...c }))),
    },
    progress,
    attribution: {
      total: attribution.total, attributed: attribution.attributed,
      orphaned: attribution.orphaned, rate: attribution.rate,
      byAuthorKind: attribution.byAuthorKind,
      orphans: attribution.orphans, rule: attribution.rule,
      rows: attribution.rows,
    },
    risks,
    integrity: { errors: integrity, ok: integrityOk },
    stats: {
      modules: project.modules.length,
      modulesL2: project.l2Modules.length,
      scenarios: project.scenarios.length,
      silentScenarios: project.scenarios.filter((s) => s.silent).length,
      acceptances: project.acceptances.length,
      p0Acceptances: project.acceptances.filter((a) => a.priority === 'P0').length,
      contracts: project.contracts.length,
      tasks: project.tasks.length,
      openQuestions: project.openQuestions.length,
      commits: project.commits.length,
      evidence: project.evidence.length,
    },
  };
}
