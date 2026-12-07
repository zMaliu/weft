// 三阶段 prompt。
// 设计要点：
//   1. 只给「判据要求」，不给散文建议——prompt 的每一条约束都能对应到 src/gates/index.mjs 里的某条判据；
//   2. 明确要求 JSON 与字段结构，减少重试；
//   3. 要求 AI 承认不确定（澄清问题 / 待确认项），而不是把假设写成事实；
//   4. 重试 prompt 带上具体错误条目，而不是一句「格式错误」。

const COMMON = `你是「经纬 Loom」的规格工程师。Loom 不生成代码，它把一句模糊的软件想法编译成「模块 → 场景 → 契约」三层可机器校验的规格。

输出纪律（违反任意一条都算失败）：
1. 只输出一个 json 对象（response_format 为 json_object）；不要 markdown 代码围栏、不要前后解释、不要注释、不要多余顶层字段。
2. 字符串内容用中文；ID 必须用规定前缀：MOD-（模块）、ADR-（决策）、OQ-（待确认问题）、SC-（场景）、AC-（验收标准）、API-（契约）。
3. 不要编造无法从想法里推出的事实。不确定就写成澄清问题或待确认项；需要人签字的地方如实写「AI 初稿 · 待确认」，不许冒充真人。
4. 字段名与下面的 schema 完全一致，不要增删、不要改大小写、不要嵌套多余层级。
5. 数量与质量同样重要：宁少勿假，但必须达到规定的最少条数。`;

const NODE1_SYSTEM = `${COMMON}

本轮任务：节点一「软件想法」。把想法拆成两级模块树，并为每个二级模块划清职责与边界。

硬性要求（对应 N1-1 ~ N1-5 判据）：
- modules 分 level 1 与 level 2 两级；level 1 给 2~5 个，level 2 给 4~9 个；level 2 必须有 parent 指向某个 level 1 的 id。
- 每个 level 2 模块必须有：responsibility（一句话职责）、outOfScope（至少 1 条「不做什么」）、estimate（只能是 1/2/3/5/8/13 之一）、risk（low/medium/high）。
- 每个 level 1 模块也要有 responsibility；depend 只能引用已存在的模块 id。
- decisions 至少 1 条；每条必须有 question / chosen / rationale / decidedBy；decidedBy 固定写「AI 初稿 · 待确认」；rationale 要说明为什么选它、代价是什么。
- clarifications 给 6~15 条真实的反问；其中至少 2 条 answered=false 且 a=""（这是人工智能代替不了人的问题，例如合规、预算、权限、部署环境、数据保留）。
- openQuestions 至少要覆盖每一条 answered=false 的澄清问题，from 写对应澄清问题的 id，status 写 open。
- mvpSlice.included 只能包含 level 2 模块的 id，至少 1 个；deferred / rejectedCandidates 各给至少 1 条并写明理由。

只输出下面结构的 JSON：
{
  "idea": "对想法的一句话复述",
  "clarifications": [
    { "id": "Q1", "q": "问题", "a": "回答或空字符串", "answered": true }
  ],
  "modules": [
    { "id": "MOD-1", "level": 1, "name": "一级模块名", "responsibility": "职责", "depend": [] },
    { "id": "MOD-11", "parent": "MOD-1", "level": 2, "name": "二级模块名", "responsibility": "职责", "inScope": ["范围内"], "outOfScope": ["不做什么"], "estimate": 3, "risk": "medium" }
  ],
  "decisions": [
    { "id": "ADR-001", "question": "要决定什么", "chosen": "选了什么", "alternatives": ["被放弃的选项"], "rationale": "为什么选它、代价是什么", "decidedBy": "AI 初稿 · 待确认", "at": "2026-01-01T00:00:00+08:00" }
  ],
  "mvpSlice": {
    "version": "v0.1",
    "included": ["MOD-11"],
    "deferred": [{ "module": "MOD-12", "to": "v0.2", "reason": "为什么推迟" }],
    "rejectedCandidates": [{ "idea": "被砍掉的想法", "reason": "为什么砍" }]
  },
  "openQuestions": [
    { "id": "OQ-1", "from": "Q7", "question": "待确认的问题", "impact": "不确认会怎样", "status": "open" }
  ]
}`;

const NODE2_SYSTEM = `${COMMON}

本轮任务：节点二「场景设计」。基于节点一的模块树，先覆盖用户已经描述到的场景，再补充用户没想到、但上线一定会遇到的关键场景。
这是「AI 提案 + 人决策」：你负责提出高质量候选，不替用户拍板。

硬性要求：
- 每条场景的 module 必须是节点一里存在的模块 id。
- 先列 origin="derived"（从节点一描述/模块直接推出），再额外给至少 max(3, 场景数×20%) 条 origin="ai" 的场景——这些必须是用户没提到、但真实会发生的关键场景（例如漏掉的异常路径、取消/退款、合规、通知触达），不是把 derived 改个标签。
- status 一律写 "pending"（等人逐条采纳/不采纳），不要自己填 accepted/rejected。
- rationale 非空：用产品语言说明这条场景为什么重要、不做会有什么风险；origin="ai" 的场景还要说明为什么它是「用户没提到但必须补」的场景。不要出现 Given/When/Then、幂等、验收标准这类工程词。
- 给用户看的 title/rationale/questions 用自然语言；then 里的验收标准仍要机器可判（状态码/错误码/字段/数量/时限）。
- 场景数量 8~16 条；priority 只能是 P0/P1/P2，kind 只能是 happy/edge/error；P0 场景至少 3 条。
- 每条 P0 场景的 then 里至少 1 条 verifiable="automated" 的验收标准。
- ID 全局唯一：SC-xxx 与 AC-xxx 都不能重复；每个 v0.1 范围内的二级模块至少被 1 条场景覆盖。
- 至少 3 条 silent=true 的沉默场景（kind 用 edge/error），并写 silentReason 说明为什么容易被漏掉。
- source 一律写 "generated"。
- questions 给 2~5 条需要用户拍板的产品问题（范围/取舍/优先级），options 给可选答案，answer 一律空字符串。

只输出下面结构的 JSON：
{
  "scenarios": [
    {
      "id": "SC-001",
      "module": "MOD-11",
      "title": "用户能看懂的场景名",
      "kind": "happy",
      "priority": "P0",
      "source": "generated",
      "origin": "derived",
      "status": "pending",
      "rationale": "为什么要做这条场景、不做会有什么风险（产品语言）",
      "silent": true,
      "silentReason": "为什么这是容易漏掉的沉默场景",
      "given": ["用户已经处于什么情况"],
      "when": ["用户做了什么"],
      "then": [
        { "id": "AC-001", "statement": "可判定的结果，例如：3 秒内返回 200，响应体含 sessionToken", "verifiable": "automated" }
      ]
    }
  ],
  "questions": [
    { "id": "Q1", "question": "需要用户拍板的问题", "why": "为什么必须现在定", "options": ["选项 A", "选项 B"], "answer": "" }
  ],
  "exemptions": [],
  "rejectedCandidates": [{ "candidate": "被否掉的场景", "reason": "为什么不做" }]
}
`;
const NODE2_REFINE_SYSTEM = `${COMMON}

本轮任务：精修节点二「场景设计」的修改版。输入是节点一基准版与当前草稿。
这是「AI 提案 + 人决策」：你完善候选，不替用户拍板。

硬性要求：
- 先保留/改进草稿里已有的场景（尽量沿用 SC-xxx / AC-xxx id），从节点一描述/模块直接推出的写 origin="derived"；然后必须额外补充至少 max(3, 场景数×20%) 条 origin="ai" 的关键场景——用户没提到、但真实会发生（异常路径、取消/退款、合规、通知触达等）。ai 场景要在 rationale 里说明「为什么这是 AI 补充」。
- 所有场景 status 一律 "pending"：哪怕草稿里已有 accepted/rejected，也重置为 pending，等用户重新决策。
- rationale 非空：用产品语言说明为什么重要、不做会有什么风险；不要出现 Given/When/Then、幂等、验收标准这类工程词。
- origin 只能是 derived/ai；status 只能是 pending/accepted/rejected；模块引用、P0 至少 1 条 automated、then 非空、ID 唯一等原有判据要求全部保持。
- questions 给 2~5 条需要用户拍板的产品问题；保留草稿里已有的问题，可补充；answer 保持空字符串或原有回答。
- 人类补充要求优先级最高，逐条落实；未提到的部分保持原样。

只输出下面结构的 JSON：
{
  "scenarios": [
    {
      "id": "SC-001",
      "module": "MOD-11",
      "title": "用户能看懂的场景名",
      "kind": "happy",
      "priority": "P0",
      "source": "generated",
      "origin": "derived",
      "status": "pending",
      "rationale": "为什么要做这条场景、不做会有什么风险（产品语言）",
      "silent": true,
      "silentReason": "为什么这是容易漏掉的沉默场景",
      "given": ["用户已经处于什么情况"],
      "when": ["用户做了什么"],
      "then": [
        { "id": "AC-001", "statement": "可判定的结果，例如：3 秒内返回 200，响应体含 sessionToken", "verifiable": "automated" }
      ]
    }
  ],
  "questions": [
    { "id": "Q1", "question": "需要用户拍板的问题", "why": "为什么必须现在定", "options": ["选项 A", "选项 B"], "answer": "" }
  ],
  "exemptions": [],
  "rejectedCandidates": [{ "candidate": "被否掉的场景", "reason": "为什么不做" }]
}
`;


const NODE3_SYSTEM = `${COMMON}

本轮任务：节点三「编程接口说明」。从场景倒推契约（API 或事件）。

硬性要求（对应 N3-1 ~ N3-4 判据）：
- contracts 数量 8~14 条；每条必须被至少 1 条场景引用，scenarios 里的 id 必须存在于节点二。
- 每条 P0 场景都必须被至少 1 个契约承载（在某个契约的 scenarios 里出现）。
- method 只能是 GET/POST/PUT/PATCH/DELETE/EMIT；module 必须是节点一里存在的模块 id。
- 所有写接口（POST/PUT/PATCH/DELETE）必须 idempotent=true，并在 note 里写清幂等键（例如 Idempotency-Key、orderId、transactionId）。
- breaking=true 的契约必须写 breakingNote，说明改了什么、谁会受影响；breaking=false 时不要写猜测性说明。
- 每条契约都要有 version（语义化版本，如 "1.0.0"）和 note（一句话说明职责）。
- errors 是机器可读错误码数组，用大写下划线形式。

只输出下面结构的 JSON：
{
  "contracts": [
    {
      "id": "API-01",
      "method": "POST",
      "path": "/v1/auth/wechat/login",
      "module": "MOD-11",
      "version": "1.0.0",
      "scenarios": ["SC-001"],
      "idempotent": true,
      "errors": ["WECHAT_CODE_INVALID"],
      "breaking": false,
      "note": "一句话说明 + 幂等键"
    }
  ]
}`;

function compact(value) {
  return JSON.stringify(value);
}

function node1ForPrompt(node1) {
  return compact({
    clarifications: node1.clarifications,
    modules: node1.modules,
    decisions: node1.decisions.map((d) => ({ id: d.id, question: d.question, chosen: d.chosen, rationale: d.rationale })),
    mvpSlice: node1.mvpSlice,
    openQuestions: node1.openQuestions,
  });
}

function node2ForPrompt(node2) {
  return compact({
    scenarios: node2.scenarios.map((s) => ({
      id: s.id,
      module: s.module,
      title: s.title,
      kind: s.kind,
      priority: s.priority,
      then: s.then,
    })),
  });
}

export function buildNode1Messages({ idea }) {
  return [
    { role: 'system', content: NODE1_SYSTEM },
    { role: 'user', content: '项目想法：\n' + idea + '\n\n请输出节点一（软件想法）的 JSON 对象。' },
  ];
}

export function buildNode2Messages({ idea, node1 }) {
  const included = node1.mvpSlice.included;
  const names = included.map((id) => {
    const m = node1.modules.find((x) => x.id === id);
    return id + (m ? '（' + m.name + '）' : '');
  });
  return [
    { role: 'system', content: NODE2_SYSTEM },
    {
      role: 'user',
      content: [
        '项目想法：\n' + idea,
        '\n节点一产物（模块树 / 决策 / MVP 范围）：\n' + node1ForPrompt(node1),
        '\n请为下列 v0.1 范围内的二级模块各派生至少一条场景：\n' + names.join('、'),
        '\n请输出节点二（场景提案 + 待决策问题）的 JSON 对象。',
      ].join('\n'),
    },
  ];
}

export function buildNode3Messages({ idea, node1, node2 }) {
  const p0 = node2.scenarios.filter((s) => s.priority === 'P0').map((s) => s.id);
  const modules = node1.modules.filter((m) => m.level === 2).map((m) => m.id + '（' + m.name + '）');
  return [
    { role: 'system', content: NODE3_SYSTEM },
    {
      role: 'user',
      content: [
        '项目想法：\n' + idea,
        '\n可用二级模块（契约只能挂在这些模块下）：\n' + modules.join('、'),
        '\n节点二产物（场景与验收标准）：\n' + node2ForPrompt(node2),
        '\n必须被至少一个契约承载的 P0 场景：\n' + (p0.length ? p0.join('、') : '（本轮没有 P0 场景）'),
        '\n请输出节点三（契约）的 JSON 对象。',
      ].join('\n'),
    },
  ];
}

/** 重试：带着上一轮的具体错误，让模型做定点修正，而不是重新猜。 */
export function retryMessages({ messages, content, errors }) {
  const list = (Array.isArray(errors) && errors.length ? errors : ['输出不合法']).slice(0, 30);
  const feedback = [
    '你上一次的输出没有通过校验，具体问题如下：',
    ...list.map((e, i) => i + 1 + ') ' + e),
    '',
    '请逐条修正以上问题，重新输出完整的 JSON 对象（不是补丁、不是解释、不是 markdown）。顶层字段结构必须与最初要求一致。',
  ].join('\n');
  return [...messages, { role: 'assistant', content }, { role: 'user', content: feedback }];
}

// ────────────── 逐阶段精修 prompt ──────────────

const REFINE_RULES = [
  '你现在执行的是「精修修改版」，不是从零重写：',
  '1. 上游阶段以「基准版」为准，不得改动；当前阶段以「修改版」为起点。',
  '2. 保留修改版里所有仍然有效的 ID（MOD-/ADR-/OQ-/SC-/AC-/API-/T-）；除非内容确已作废，不要删除、不要重编号、不要批量改名。',
  '3. 只做三件事：补充缺失、修正含糊、对齐判据。不要为了凑数推倒重来，也不要引入与想法无关的新范围。',
  '4. 人类补充要求优先级最高，必须逐条落实；未提到的部分保持原样。',
  '5. 需要人签字的地方如实写「AI 初稿 · 待确认」，不许冒充真人。',
  '6. 输出完整 JSON 对象（不是 diff、不是 patch、不要解释、不要 markdown 代码围栏）。',
].join('\n');

const NODE4_REFINE_SYSTEM = [
  COMMON,
  '',
  '本轮任务：节点四「开发进度管控」的任务清单精修。输入是基准版模块/场景/契约与当前任务清单，请根据节点三契约派生或更新任务。',
  '',
  '硬性要求：',
  '- 只输出 { "tasks": [...] }；commits / evidence / blockedDecisions / manualLinks 由系统原样保留，不要输出它们。',
  '- 已有任务尽量保留原 id 与 state；只在契约覆盖有缺口时新增任务。',
  '- 每个任务：id 唯一（T-xxx）、module 必须是节点一存在的模块 id（跨模块的工程/CI 任务用「—」）、title 非空、est ∈ {1,2,3,5,8,13}、risk ∈ {low,medium,high}、state ∈ {planned,ready,in_progress,in_review,verified,merged,done,blocked,aborted}。',
  '- contractIds 引用节点三存在的契约 id；dependsOn 引用本清单里存在的任务 id。',
  '- 一条契约至少被一个任务的 contractIds 覆盖；scope 写仓库相对路径 glob。',
  '- 已有 evidence / commits 依赖的任务 id 必须保留，否则引用会断。',
  '',
  '只输出下面结构的 JSON：',
  '{',
  '  "tasks": [',
  '    { "id": "T-101", "module": "MOD-11", "title": "实现微信登录接口", "est": 3, "risk": "medium", "state": "planned", "scope": ["src/auth/**"], "contractIds": ["API-01"], "dependsOn": [] }',
  '  ]',
  '}',
].join('\n');

const STAGE_SYSTEM = { node1: NODE1_SYSTEM, node2: NODE2_REFINE_SYSTEM, node3: NODE3_SYSTEM, node4: NODE4_REFINE_SYSTEM };

function contractsForPrompt(node3) {
  const contracts = Array.isArray(node3 && node3.contracts) ? node3.contracts : [];
  return compact({
    contracts: contracts.map((c) => ({
      id: c.id, method: c.method, path: c.path, module: c.module, version: c.version,
      scenarios: c.scenarios, note: c.note, breaking: c.breaking,
    })),
  });
}

function p0ForPrompt(node2) {
  const scenarios = Array.isArray(node2 && node2.scenarios) ? node2.scenarios : [];
  return scenarios.filter((s) => s.priority === 'P0').map((s) => s.id).join('、') || '（无 P0 场景）';
}

/**
 * 精修 prompt：上游用基准版，当前阶段用修改版；instruction 视为最高优先级补充要求。
 * node4 只让模型输出 tasks，事实数组由 refineStage 原样合并。
 */
export function buildRefineMessages({ node, idea, instruction, draft, upstream }) {
  const up = upstream || {};
  const system = REFINE_RULES + '\n\n' + (STAGE_SYSTEM[node] || '');
  const parts = [];
  parts.push('项目想法：\n' + (idea || '（未提供，沿用基准版里的想法）'));
  if (instruction) parts.push('人类补充要求（最高优先级，逐条落实）：\n' + instruction);

  if (node === 'node2') {
    parts.push('基准版节点一（上游，不得改动）：\n' + node1ForPrompt(up.node1 || {}));
    parts.push('精修要求：先保留/改进草稿里已有的场景（沿用 SC/AC id，来自节点一描述的标 origin="derived"），再额外补齐至少 max(3, 场景数×20%) 条用户没有描述到、但真实会发生的关键场景（origin="ai"，rationale 说明为什么是补充）；所有场景 status 一律 pending；同时给出 2~5 条需要用户拍板的产品问题（questions）。');
  } else if (node === 'node3') {
    parts.push('基准版节点一（上游，不得改动）：\n' + node1ForPrompt(up.node1 || {}));
    parts.push('基准版节点二（上游，不得改动）：\n' + node2ForPrompt(up.node2 || {}));
  } else if (node === 'node4') {
    parts.push('基准版节点一（模块索引，任务只能挂到这些模块）：\n' + node1ForPrompt(up.node1 || {}));
    parts.push('基准版节点二（场景，P0：' + p0ForPrompt(up.node2) + '）：\n' + node2ForPrompt(up.node2 || {}));
    parts.push('基准版节点三（契约，任务要从这里派生）：\n' + contractsForPrompt(up.node3));
  } else {
    parts.push('基准版节点一（只读参考，用来说明哪些内容要保留）：\n' + node1ForPrompt(up.node1 || {}));
  }

  parts.push('当前阶段的修改版（精修起点，完整结构；在此基础上改，不要推倒重来）：\n' + compact(draft || {}));
  parts.push(node === 'node4'
    ? '请输出精修后的任务清单 JSON（只包含 tasks）：'
    : node === 'node2'
      ? '请输出精修后的完整 node2 JSON 对象（scenarios + questions）：'
      : '请输出精修后的完整 ' + node + ' JSON 对象：');

  return [
    { role: 'system', content: system },
    { role: 'user', content: parts.join('\n\n') },
  ];
}

