// 规格图谱：整个平台的唯一事实源。
// 约束：这里的实体一旦生成 ID，就永远不变；所有下游（场景/契约/任务/提交/证据）都靠 ID 挂靠。

export const ENTITY = Object.freeze({
  MODULE: 'module',
  SCENARIO: 'scenario',
  ACCEPTANCE: 'acceptance',
  CONTRACT: 'contract',
  TASK: 'task',
  EVIDENCE: 'evidence',
  COMMIT: 'commit',
});

export const ID_PREFIX = Object.freeze({
  MODULE: 'MOD-',
  SCENARIO: 'SC-',
  ACCEPTANCE: 'AC-',
  CONTRACT: 'API-',
  TASK: 'T-',
  EVIDENCE: 'EV-',
});

// 四关：项目的状态机。任何一个项目在任何时刻都停在这四关之一。
export const STAGES = Object.freeze([
  {
    key: 'node1', order: 1, name: '软件想法', en: 'IDEA',
    question: '要做成什么？边界在哪？什么先不做？',
    input: '一句人话',
    action: '反问澄清，逼出假设',
    output: '模块树 + ADR + MVP 切片',
    handoff: 'MOD-xxx 稳定 ID',
    owner: 'AI 提问 / 人拍板',
  },
  {
    key: 'node2', order: 2, name: '场景设计', en: 'SCENARIO',
    question: '它会被谁、在什么情况下用？哪些是 AI 补充、需要你决定？',
    input: '模块 ID + 你的描述',
    action: 'AI 完善已有场景，补充你没描述到的',
    output: '场景提案 + 待决策清单',
    handoff: 'SC-xxx 稳定 ID + 人的决定',
    owner: 'AI 提案 / 人决策',
  },
  {
    key: 'node3', order: 3, name: '编程接口说明', en: 'CONTRACT',
    question: '它们怎么对接？谁能依赖谁？',
    input: '验收标准',
    action: '从场景倒推契约，同源生成骨架',
    output: '契约 + 可运行工程骨架',
    handoff: 'API-xxx + 契约依赖',
    owner: 'AI 生成 / 人定约束',
  },
  {
    key: 'node4', order: 4, name: '开发进度管控', en: 'PROGRESS',
    question: '做到哪了？哪里有风险？谁该决策？',
    input: '契约依赖',
    action: '事件驱动状态，验证门换证据',
    output: '证据覆盖 + 三口径进度 + 风险雷达',
    handoff: '回到节点二：验收标准是否全部被证据覆盖',
    owner: 'AI 执行 / 人只在阻塞与签字时出现',
  },
]);

export const STATE = Object.freeze({
  planned: { score: 0, cn: '计划' },
  ready: { score: 0, cn: '就绪' },
  in_progress: { score: 0.3, cn: '进行中' },
  in_review: { score: 0.6, cn: '评审中' },
  verified: { score: 0.85, cn: '已验证' },
  merged: { score: 1, cn: '已合并' },
  done: { score: 1, cn: '完成' },
  blocked: { score: 0.3, cn: '阻塞' },
});

export const RISK_FACTOR = Object.freeze({ low: 1, medium: 1.3, high: 1.6 });

// 把种子数据整理成可查询的图。索引是为了让判据可以 O(1) 查，而不是到处 filter。
export function makeProject(seed) {
  const modules = seed.node1.modules;
  const scenarios = seed.node2.scenarios;
  const contracts = seed.node3.contracts;
  const tasks = seed.node4.tasks;

  const byId = (list) => new Map(list.map((x) => [x.id, x]));
  const moduleIndex = byId(modules);
  const scenarioIndex = byId(scenarios);
  const contractIndex = byId(contracts);
  const taskIndex = byId(tasks);

  // 「不采纳」的场景仍留在数据里（可审计），但不参与判据、契约覆盖与证据要求。
  const activeScenarios = scenarios.filter((s) => (s.status || 'accepted') !== 'rejected');
  const acceptances = activeScenarios.flatMap((s) =>
    (s.then || []).map((a) => ({ ...a, scenarioId: s.id, moduleId: s.module, priority: s.priority }))
  );

  const v01Modules = new Set(seed.node1.mvpSlice.included);

  return {
    seed,
    project: seed.project,
    modules,
    scenarios,
    activeScenarios,
    contracts,
    tasks,
    acceptances,
    moduleIndex,
    scenarioIndex,
    contractIndex,
    taskIndex,
    acceptanceIndex: byId(acceptances),
    v01Modules,
    l2Modules: modules.filter((m) => m.level === 2),
    p0Scenarios: activeScenarios.filter((s) => s.priority === 'P0'),
    exemptions: seed.node2.exemptions || [],
    commits: seed.node4.commits,
    evidence: seed.node4.evidence,
    openQuestions: seed.node1.openQuestions,
    clarifications: seed.node1.clarifications,
    decisions: seed.node1.decisions,
  };
}

// 一致性检查：ID 引用必须存在。这是整张图谱的地基，坏了上层全错。
export function checkReferences(project) {
  const errors = [];
  for (const s of project.scenarios) {
    if (!project.moduleIndex.has(s.module)) errors.push('场景 ' + s.id + ' 指向不存在的模块 ' + s.module);
  }
  for (const c of project.contracts) {
    for (const sid of c.scenarios) {
      if (!project.scenarioIndex.has(sid)) errors.push('契约 ' + c.id + ' 指向不存在的场景 ' + sid);
    }
  }
  for (const t of project.tasks) {
    for (const cid of t.contractIds || []) {
      if (!project.contractIndex.has(cid)) errors.push('任务 ' + t.id + ' 指向不存在的契约 ' + cid);
    }
  }
  for (const e of project.evidence) {
    if (!project.taskIndex.has(e.task)) errors.push('证据 ' + e.id + ' 指向不存在的任务 ' + e.task);
    for (const aid of e.accepts) {
      if (!project.acceptanceIndex.has(aid)) errors.push('证据 ' + e.id + ' 指向不存在的验收标准 ' + aid);
    }
  }
  return errors;
}
