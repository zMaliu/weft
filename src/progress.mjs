// 进度：三个口径必须一起读。
// 任何一个单一数字都会被误读：数任务会让小任务堆出来的假象，加权会让部分完成显得乐观，
// 只有「完全完成的工作量」才接近交付真相。所以驾驶舱同时给三个。

import { RISK_FACTOR, STATE } from './spec/model.mjs';

export function computeProgress(project) {
  const excluded = project.tasks.filter((t) => t.state === 'aborted');
  const rows = project.tasks.filter((t) => t.state !== 'aborted').map((t) => {
    const rf = RISK_FACTOR[t.risk] || 1;
    const weight = t.est * rf;
    const score = STATE[t.state] ? STATE[t.state].score : 0;
    return {
      id: t.id,
      title: t.title,
      module: t.module,
      estimate: t.est,
      risk: t.risk,
      state: t.state,
      stateCn: STATE[t.state] ? STATE[t.state].cn : t.state,
      weight: Number(weight.toFixed(2)),
      score,
      contribution: Number((weight * score).toFixed(2)),
    };
  });

  const totalWeight = rows.reduce((a, r) => a + r.weight, 0);
  const weightedScore = rows.reduce((a, r) => a + r.contribution, 0);
  const completedWeight = rows.filter((r) => r.score >= 1).reduce((a, r) => a + r.weight, 0);
  const doneCount = rows.filter((r) => r.score >= 1).length;
  const remainingPoints = rows.filter((r) => r.score < 1).reduce((a, r) => a + r.estimate, 0);

  // 分母为 0 时不能算百分比：刚生成、还没有任务的草稿项目必须显示「暂无」，而不是 NaN。
  const ratio = (numerator, denominator) => (denominator > 0 ? (numerator / denominator) * 100 : 0);
  const weightedPct = ratio(weightedScore, totalWeight);
  const completedWeightPct = ratio(completedWeight, totalWeight);
  const naivePct = ratio(doneCount, rows.length);

  const byState = rows.reduce((acc, r) => {
    acc[r.state] = (acc[r.state] || 0) + 1;
    return acc;
  }, {});

  const heaviestRemaining = rows
    .filter((r) => r.score < 1)
    .sort((a, b) => b.weight - a.weight)
    .slice(0, 4);

  return {
    formula: 'progress = Σ(estimate × riskFactor × score) / Σ(estimate × riskFactor)',
    headline: {
      weightedPct: Number(weightedPct.toFixed(1)),
      completedWeightPct: Number(completedWeightPct.toFixed(1)),
      naiveTaskPct: Number(naivePct.toFixed(1)),
      reading: rows.length === 0
        ? '还没有任务：节点四尚未开始，进度没有可计算的分母。先让规格通过前三关，再从契约派生任务。'
        : Math.abs(naivePct - completedWeightPct) < 8
          ? '三个口径基本一致（' + naivePct.toFixed(0) + ' / ' + completedWeightPct.toFixed(0) + ' / ' + weightedPct.toFixed(1) + '%），说明任务粒度与风险分布均衡，这个进度可信。'
          : '任务数 ' + naivePct.toFixed(0) + '% 会让人以为过半；真正完成并可交付的工作量只有 ' +
            completedWeightPct.toFixed(0) + '%；加权 ' + weightedPct.toFixed(1) +
            '% 计入了已开工未验证的部分。差额就是风险敞口。',
    },
    totals: {
      tasks: rows.length,
      totalWeight: Number(totalWeight.toFixed(2)),
      weightedScore: Number(weightedScore.toFixed(2)),
      completedWeight: Number(completedWeight.toFixed(2)),
      remainingEstimatePoints: remainingPoints,
    },
    byState,
    excludedTasks: excluded.map((t) => ({ id: t.id, title: t.title, note: t.note || '已从本期范围移除' })),
    heaviestRemaining,
    rows,
  };
}

// 风险雷达：只输出「规则命中」的信号，不做主观判断，每条都能点回原始事实。
export function computeRisks(project, progress) {
  const risks = [];
  const now = new Date(project.project.generatedAt).getTime();

  for (const t of project.tasks) {
    if (t.state === 'blocked') {
      risks.push({
        type: '阻塞', level: 'high', subject: t.id + ' ' + t.title,
        detail: t.blockReason || '任务处于阻塞态',
        action: '需要人决策：绕开、降级，还是等待外部依赖',
        trace: project.seed.project.id + '#' + t.id,
      });
    }
    if (t.drift) {
      risks.push({
        type: '偏离', level: 'medium', subject: t.id + ' ' + t.title,
        detail: '改动越出任务声明的写作用域',
        action: '已暂停该 run，等待确认是「补充范围」还是「做错了」',
        trace: project.seed.project.id + '#' + t.id,
      });
    }
    if (t.state === 'in_review' && t.pr) {
      risks.push({
        type: '积压', level: 'low', subject: t.pr + ' ' + t.title,
        detail: '等待评审中',
        action: '提醒评审人；若同时存在偏离信号，可考虑直接砍掉',
        trace: project.seed.project.id + '#' + t.id,
      });
    }
  }

  const unfinished = progress.rows.filter((r) => r.score < 1);
  const highRisk = unfinished.filter((r) => r.risk === 'high').length;
  if (highRisk > 0) {
    risks.push({
      type: '赤字', level: 'medium', subject: '剩余高风险的 ' + highRisk + ' 个任务',
      detail: '剩余 ' + progress.totals.remainingEstimatePoints + ' 点中，高风险任务占 ' + highRisk + ' 个',
      action: '优先处理高风险任务，或明确砍掉其中一部分',
      trace: project.seed.project.id + '#progress',
    });
  }

  return risks;
}
