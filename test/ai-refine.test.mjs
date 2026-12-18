// refineStage 的离线测试：不打网络、不读 .env、不打印凭据。
// 覆盖：精修通过校验、保留有效 ID、失败后带错误重试一次、node4 只精修 tasks 且事实数组原样保留、
//       node4 非法任务被拒、上游基准版预检、输入参数校验。

import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildReport } from '../src/report.mjs';
import { makeProject, checkReferences } from '../src/spec/model.mjs';
import { refineStage, assembleProject, AiError } from '../src/ai/index.mjs';
import { validateNode1, validateNode2, validateNode3, validateNode4 } from '../src/ai/validate.mjs';

const clone = (value) => JSON.parse(JSON.stringify(value));

async function withEnv(patch, fn) {
  const saved = {};
  for (const key of Object.keys(patch)) {
    saved[key] = process.env[key];
    if (patch[key] === undefined) delete process.env[key];
    else process.env[key] = patch[key];
  }
  try {
    return await fn();
  } finally {
    for (const key of Object.keys(saved)) {
      if (saved[key] === undefined) delete process.env[key];
      else process.env[key] = saved[key];
    }
  }
}

function fixture() {
  const node1 = {
    idea: '邻里团购小程序：团长开团，邻居下单，到店自提',
    clarifications: [
      { id: 'Q1', q: '这个产品给谁用？', a: '小区居民与团长', answered: true },
      { id: 'Q2', q: '需要在线支付吗？', a: '需要，微信支付', answered: true },
      { id: 'Q3', q: '有食品经营合规要求吗？', a: '', answered: false },
    ],
    modules: [
      { id: 'MOD-1', level: 1, name: '用户与认证', responsibility: '用户身份与登录态', depend: [] },
      { id: 'MOD-2', level: 1, name: '团购与订单', responsibility: '开团、下单与支付', depend: ['MOD-1'] },
      { id: 'MOD-11', parent: 'MOD-1', level: 2, name: '微信登录', responsibility: 'code2Session 换取 openid 并签发会话', inScope: ['静默登录'], outOfScope: ['手机号'], estimate: 3, risk: 'medium' },
      { id: 'MOD-21', parent: 'MOD-2', level: 2, name: '开团与档期', responsibility: '创建团购并设置截单时间', inScope: ['创建团购'], outOfScope: ['自动选品'], estimate: 5, risk: 'low' },
    ],
    decisions: [
      {
        id: 'ADR-001',
        question: '超卖保护用哪种并发控制？',
        chosen: '数据库乐观锁',
        alternatives: ['Redis 预扣库存'],
        rationale: '峰值 50 单/分钟，乐观锁足够且运维简单',
        decidedBy: 'AI 初稿 · 待确认',
        at: '2026-12-04T10:00:00+08:00',
      },
    ],
    mvpSlice: {
      version: 'v0.1',
      included: ['MOD-11', 'MOD-21'],
      deferred: [{ module: 'MOD-42', to: 'v0.2', reason: '订阅消息不影响主流程' }],
      rejectedCandidates: [{ idea: '购物车', reason: '一次只买 1–2 件' }],
    },
    openQuestions: [],
  };

  const node2 = {
    scenarios: [
      {
        id: 'SC-001', module: 'MOD-11', title: '微信一键登录', kind: 'happy', priority: 'P0', source: 'generated',
        origin: 'derived', status: 'accepted', rationale: '邻居进小程序第一件事就是登录；登录不顺会直接流失',
        given: ['用户未登录'], when: ['点击微信登录'], then: [{ id: 'AC-001', statement: '3 秒内返回 200 且响应体含 sessionToken', verifiable: 'automated' }],
      },
      {
        id: 'SC-002', module: 'MOD-21', title: '团长创建团购', kind: 'happy', priority: 'P0', source: 'generated',
        origin: 'derived', status: 'accepted', rationale: '没有开团入口团长就没法做生意，这是整个产品的起点',
        given: ['团长已登录'], when: ['提交开团表单'], then: [{ id: 'AC-002', statement: '返回 201 并生成 groupId，截单时间写入数据库', verifiable: 'automated' }],
      },
      {
        id: 'SC-003', module: 'MOD-11', title: '登录态过期静默续期', kind: 'edge', priority: 'P1', source: 'generated',
        origin: 'ai', status: 'accepted', rationale: '用户不会主动提登录过期，但它是线上投诉第一名的卡点（AI 补充）',
        given: ['sessionToken 已过期'], when: ['打开需要登录的页面'], then: [{ id: 'AC-003', statement: '自动刷新 token，用户无感知', verifiable: 'automated' }],
      },
      {
        id: 'SC-004', module: 'MOD-21', title: '团长取消团购', kind: 'edge', priority: 'P1', source: 'generated',
        origin: 'ai', status: 'accepted', rationale: '用户没提取消流程，但团开不起来时必须有退路，否则已付款订单会卡住（AI 补充）',
        given: ['团购已有已付款订单'], when: ['团长点击取消团购'], then: [{ id: 'AC-004', statement: '返回 202 并记录取消原因，已付款订单进入待处理队列', verifiable: 'automated' }],
      },
      {
        id: 'SC-005', module: 'MOD-21', title: '截单后仍有人想下单', kind: 'error', priority: 'P2', source: 'generated',
        origin: 'ai', status: 'accepted', rationale: '用户没描述截单后的边界，但邻居晚一分钟点进来很常见，不处理会反复客服（AI 补充）',
        given: ['团购已过截单时间'], when: ['用户点击购买'], then: [{ id: 'AC-005', statement: '返回 409 与「已截单」提示，不创建订单', verifiable: 'automated' }],
      },
    ],
    questions: [
      { id: 'Q1', question: 'v0.1 要不要做退款？', why: '退款涉及资金与合规，必须在开工前定', options: ['做线上退款', '线下团长处理'], answer: '' },
      { id: 'Q2', question: '通知先做小程序内提示还是微信订阅消息？', why: '决定是否要申请订阅消息模板', options: ['先页面提示', '直接上订阅消息'], answer: '' },
    ],
    exemptions: [],
    rejectedCandidates: [],
  };

  const node3 = {
    contracts: [
      { id: 'API-01', method: 'POST', path: '/v1/auth/wechat/login', module: 'MOD-11', version: '1.0.0', scenarios: ['SC-001'], idempotent: true, errors: ['WECHAT_CODE_INVALID'], breaking: false, note: 'code2Session；幂等键=code' },
      { id: 'API-02', method: 'POST', path: '/v1/groups', module: 'MOD-21', version: '1.0.0', scenarios: ['SC-002'], idempotent: true, errors: ['GROUP_CLOSED'], breaking: false, note: '开团；幂等键=Idempotency-Key' },
    ],
  };

  const node4 = {
    tasks: [
      { id: 'T-101', module: 'MOD-11', title: '微信登录接口', est: 3, risk: 'medium', state: 'merged', scope: ['src/auth/**'], contractIds: ['API-01'], dependsOn: [] },
      { id: 'T-102', module: 'MOD-21', title: '开团接口', est: 5, risk: 'low', state: 'ready', scope: ['src/groups/**'], contractIds: ['API-02'], dependsOn: [] },
      { id: 'T-103', module: '—', title: '项目骨架与 CI', est: 2, risk: 'low', state: 'done', scope: ['**/*'], contractIds: [], dependsOn: [] },
    ],
    commits: [{ sha: 'abc1234', at: '2026-12-04T10:10:00+08:00', author: 'agent:coder', msg: 'feat(auth): 微信登录', trailers: { Task: 'T-101' } }],
    evidence: [{ id: 'EV-01', task: 'T-101', kind: 'ci', accepts: ['AC-001'], payload: { unit: '8/8' }, at: '2026-12-04T10:20:00+08:00' }],
    blockedDecisions: [],
    manualLinks: [],
  };

  return { node1, node2, node3, node4 };
}

function seedFixture() {
  const f = fixture();
  const v1 = validateNode1(f.node1, { idea: f.node1.idea });
  assert.deepEqual(v1.errors, [], 'fixture 节点一应合法');
  const v2 = validateNode2(f.node2, v1.node);
  assert.deepEqual(v2.errors, [], 'fixture 节点二应合法');
  const v3 = validateNode3(f.node3, v1.node, v2.node);
  assert.deepEqual(v3.errors, [], 'fixture 节点三应合法');
  return { f, v1, v2, v3 };
}

// 用 stub fetch 模拟 DeepSeek，记录请求体，便于断言「prompt 里带了修改版 / 补充要求 / 上次错误」。
function stubDeepSeek(responses) {
  const realFetch = globalThis.fetch;
  const calls = [];
  let index = 0;
  globalThis.fetch = async (url, init) => {
    calls.push({ url: String(url), body: init && init.body ? String(init.body) : '' });
    const content = responses[Math.min(index, responses.length - 1)];
    index += 1;
    return {
      ok: true,
      status: 200,
      text: async () => JSON.stringify({
        model: 'deepseek-chat',
        usage: { prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 },
        choices: [{ message: { content } }],
      }),
    };
  };
  return {
    get calls() { return calls; },
    messages(i) { return JSON.parse(calls[i].body).messages; },
    restore() { globalThis.fetch = realFetch; },
  };
}

test('refineStage 输入校验：node 非法 / 缺 seed / 缺 draft 都是 AiError(400) 且不发请求', async () => {
  const { f } = seedFixture();
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; throw new Error('测试禁止网络'); };
  try {
    await assert.rejects(
      () => refineStage({ node: 'node9', idea: 'x', seed: f, draft: f.node1 }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_NODE_INVALID'
    );
    await assert.rejects(
      () => refineStage({ node: 'node1', idea: 'x', draft: f.node1 }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_SEED_REQUIRED'
    );
    await assert.rejects(
      () => refineStage({ node: 'node1', idea: 'x', seed: f }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_DRAFT_REQUIRED'
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('refineStage：未配置凭据抛 503，且不发网络请求', async () => {
  const { f } = seedFixture();
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; throw new Error('测试禁止网络'); };
  try {
    await withEnv({ DEEPSEEK_API_KEY: undefined }, async () => {
      await assert.rejects(
        () => refineStage({ node: 'node1', idea: f.node1.idea, seed: f, draft: f.node1 }),
        (err) => err instanceof AiError && err.status === 503 && err.code === 'AI_NOT_CONFIGURED'
      );
    });
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('refineStage node1：精修通过校验，保留原有 ID，prompt 带上修改版与人类补充要求', async () => {
  const { f } = seedFixture();
  const stub = stubDeepSeek([JSON.stringify(f.node1)]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-refine-key' }, async () => {
      const result = await refineStage({
        node: 'node1',
        idea: f.node1.idea,
        seed: f,
        draft: f.node1,
        instruction: '补充一条与食品合规相关的待确认项',
      });
      assert.equal(stub.calls.length, 1, '合法输出不应重试');
      assert.deepEqual(result.usage, { promptTokens: 10, completionTokens: 20, totalTokens: 30 });
      assert.equal(result.model, 'deepseek-chat');
      assert.deepEqual(validateNode1(result.draft, { idea: f.node1.idea }).errors, []);

      const ids = result.draft.modules.map((m) => m.id);
      assert.ok(ids.includes('MOD-11') && ids.includes('MOD-21') && ids.includes('ADR-001') === false, '应保留模块 ID');
      assert.ok(result.draft.decisions.some((d) => d.id === 'ADR-001'), '应保留 ADR-001');

      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /人类补充要求/);
      assert.match(user, /食品合规/);
      assert.match(user, /当前阶段的修改版/);
      assert.match(user, /MOD-11/);
      assert.ok(!JSON.stringify(result).includes('deepseek-fixture-refine-key'), '结果不得泄露 key');
    });
  } finally {
    stub.restore();
  }
});

test('refineStage node1：首次输出不合法时带错误重试一次，usage 累计', async () => {
  const { f } = seedFixture();
  const broken = clone(f.node1);
  broken.modules.find((m) => m.id === 'MOD-11').estimate = 4;
  const stub = stubDeepSeek([JSON.stringify(broken), JSON.stringify(f.node1)]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-refine-key' }, async () => {
      const result = await refineStage({ node: 'node1', idea: f.node1.idea, seed: f, draft: f.node1 });
      assert.equal(stub.calls.length, 2, '应重试一次');
      assert.deepEqual(result.usage, { promptTokens: 20, completionTokens: 40, totalTokens: 60 });
      assert.deepEqual(validateNode1(result.draft, { idea: f.node1.idea }).errors, []);

      const retryUser = stub.messages(1).slice(-1)[0].content;
      assert.match(retryUser, /没有通过校验/);
      assert.match(retryUser, /estimate/, '重试 prompt 必须带上一条具体错误');
    });
  } finally {
    stub.restore();
  }
});

test('refineStage node2：产出全是 pending 提案（origin/rationale/questions），draftGate 预期 4/5', async () => {
  const { f, v1, v3 } = seedFixture();
  const stub = stubDeepSeek([JSON.stringify(f.node2)]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-refine-key' }, async () => {
      const result = await refineStage({ node: 'node2', idea: f.node1.idea, seed: f, draft: f.node2 });

      // 1) 提案字段齐全，且全部 pending（含原本 accepted 的草稿场景也会被重置）
      assert.deepEqual(result.draft.scenarios.map((s) => s.id).sort(), ['SC-001', 'SC-002', 'SC-003', 'SC-004', 'SC-005']);
      assert.ok(result.draft.scenarios.filter((s) => s.origin === 'ai').length >= 3, 'AI 补充场景必须至少 3 条');
      for (const scenario of result.draft.scenarios) {
        assert.equal(scenario.status, 'pending', scenario.id + ' 必须是 pending');
        assert.ok(['derived', 'ai'].includes(scenario.origin), scenario.id + ' 必须标注 origin');
        assert.ok(scenario.rationale.length > 0, scenario.id + ' 必须有 rationale');
      }
      assert.ok(result.draft.questions.length >= 2 && result.draft.questions.length <= 5, 'questions 应为 2~5 条');
      assert.ok(result.draft.questions.every((q) => q.question && typeof q.answer === 'string'));
      assert.deepEqual(validateNode2(result.draft, f.node1).errors, []);

      // 2) draftGate：N2-1~N2-4 通过，N2-5「AI 提案都有人决策」因 pending 未过 => 4/5
      const seed = {
        schemaVersion: 1,
        project: { id: 'prj_refine_gate', name: 'refine gate', release: 'v0.1', generatedAt: '2026-12-04T10:00:00+08:00', note: 'test' },
        node1: v1.node,
        node2: result.draft,
        node3: v3.node,
        node4: { tasks: [], commits: [], evidence: [], blockedDecisions: [], manualLinks: [] },
      };
      const report = buildReport(seed);
      const stage2 = report.stages[1];
      assert.equal(stage2.total, 5, 'node2 现在应有 5 条判据');
      assert.equal(stage2.passed, 4, 'node2 精修后应为 4/5');
      assert.equal(stage2.ok, false);
      assert.deepEqual(stage2.failed, ['N2-5']);
      for (const check of stage2.checks) {
        if (check.id === 'N2-5') continue;
        assert.equal(check.passed, true, check.id + ' 应通过：' + check.detail);
      }

      // 3) prompt 明确要求「保留已有 + 补 ai 场景 + 全部 pending + questions」
      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /基准版节点一/);
      assert.match(user, /origin="ai"/);
      assert.match(user, /status 一律 pending/);
      assert.match(user, /questions/);
      assert.match(user, /SC-001/);
    });
  } finally {
    stub.restore();
  }
});

test('assembleProject：node2 全是 pending 提案时可以保存，只放行 N2-5 待决策', () => {
  const { f, v1, v3 } = seedFixture();
  const pendingNode2 = clone(f.node2);
  for (const scenario of pendingNode2.scenarios) scenario.status = 'pending';

  const seed = assembleProject({
    idea: f.node1.idea,
    name: 'Pending Proposals',
    node1: f.node1,
    node2: pendingNode2,
    node3: f.node3,
  });
  assert.equal(seed.node2.scenarios.every((s) => s.status === 'pending'), true);
  assert.match(seed.project.note, /pending/);
  assert.equal(seed.node2.questions.length, 2);

  const report = buildReport(seed);
  assert.deepEqual(report.stages[1].failed, ['N2-5']);
  assert.equal(report.stages[1].passed, 4);
  assert.equal(report.stages[0].ok, true);
  assert.equal(report.stages[2].ok, true);
});

test('node2 兼容老数据：没有 origin/status/rationale 时按 derived/accepted 处理，仍能通过校验', () => {
  const { f } = seedFixture();
  const legacy = clone(f.node2);
  delete legacy.questions;
  for (const scenario of legacy.scenarios) {
    delete scenario.origin;
    delete scenario.status;
    delete scenario.rationale;
  }
  const result = validateNode2(legacy, f.node1);
  assert.deepEqual(result.errors, []);
  assert.ok(result.node.scenarios.every((s) => s.origin === 'derived' && s.status === 'accepted'));
  assert.deepEqual(result.node.questions, []);
});

test('node2 新 schema 校验：非法 origin/status、缺 rationale、questions 结构错误都会被拒', () => {
  const { f } = seedFixture();
  const bad = clone(f.node2);
  bad.scenarios[0].origin = 'generated';
  bad.scenarios[1].status = 'done';
  delete bad.scenarios[2].rationale;
  bad.questions = [
    { id: 'Q1', question: '', options: [], answer: '' },
    { id: 'Q1', question: '重复 id 的问题', options: [], answer: '' },
  ];

  const result = validateNode2(bad, f.node1);
  const joined = result.errors.join('\n');
  assert.match(joined, /origin/);
  assert.match(joined, /status/);
  assert.match(joined, /rationale/);
  assert.match(joined, /question: 不能为空/);
  assert.match(joined, /重复（Q1）/);
});

test('node2 AI 补充场景不足：校验直接报错，refine 带错误重试后抛 422', async () => {
  const { f } = seedFixture();
  const allDerived = clone(f.node2);
  for (const scenario of allDerived.scenarios) scenario.origin = 'derived';

  // 1) 校验层：origin='ai' 少于 max(3, 场景数×20%) 必须报「缺少 AI 补充场景」
  const direct = validateNode2(allDerived, f.node1, { requireProposalFields: true, requireQuestions: true, requireAiScenarios: true });
  assert.ok(direct.errors.some((e) => /缺少 AI 补充场景/.test(e) && /origin='ai'/.test(e)), direct.errors.join('；'));

  // 2) 精修路径：第一次输出不合法 → 带错误重试一次 → 仍不合法则 422
  const stub = stubDeepSeek([JSON.stringify(allDerived), JSON.stringify(allDerived)]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-refine-key' }, async () => {
      await assert.rejects(
        () => refineStage({ node: 'node2', idea: f.node1.idea, seed: f, draft: f.node2 }),
        (err) => {
          assert.ok(err instanceof AiError);
          assert.equal(err.status, 422);
          assert.equal(err.code, 'AI_VALIDATION');
          assert.equal(err.detail.attempts, 2);
          assert.ok(err.detail.errors.some((e) => /缺少 AI 补充场景/.test(e)));
          return true;
        }
      );
    });
    assert.equal(stub.calls.length, 2, '应带错误重试一次');
    const retryUser = stub.messages(1).slice(-1)[0].content;
    assert.match(retryUser, /缺少 AI 补充场景/, '重试 prompt 必须带上「缺少 AI 补充场景」');
  } finally {
    stub.restore();
  }
});

test('refineStage node2：两次都缺 questions 时 422（AI 提案必须带待决策问题）', async () => {
  const { f } = seedFixture();
  const noQuestions = clone(f.node2);
  delete noQuestions.questions;
  const stub = stubDeepSeek([JSON.stringify(noQuestions), JSON.stringify(noQuestions)]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-refine-key' }, async () => {
      await assert.rejects(
        () => refineStage({ node: 'node2', idea: f.node1.idea, seed: f, draft: f.node2 }),
        (err) => {
          assert.ok(err instanceof AiError);
          assert.equal(err.status, 422);
          assert.equal(err.code, 'AI_VALIDATION');
          assert.ok(err.detail.errors.some((e) => /questions/.test(e)));
          return true;
        }
      );
    });
    assert.equal(stub.calls.length, 2);
  } finally {
    stub.restore();
  }
});

test('refineStage node3：精修后的契约保留原 ID 并过判据', async () => {
  const { f } = seedFixture();
  const stub = stubDeepSeek([JSON.stringify(f.node3)]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-refine-key' }, async () => {
      const result = await refineStage({ node: 'node3', idea: f.node1.idea, seed: f, draft: f.node3 });
      assert.deepEqual(validateNode3(result.draft, f.node1, f.node2).errors, []);
      assert.deepEqual(result.draft.contracts.map((c) => c.id).sort(), ['API-01', 'API-02']);
    });
  } finally {
    stub.restore();
  }
});

test('refineStage node3：基准版上游不合法时直接 422，不发请求', async () => {
  const { f } = seedFixture();
  const brokenSeed = { ...f, node2: clone(f.node2) };
  brokenSeed.node2.scenarios[0].then[0].verifiable = 'manual'; // P0 不再有 automated
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; throw new Error('测试禁止网络'); };
  try {
    await assert.rejects(
      () => refineStage({ node: 'node3', idea: f.node1.idea, seed: brokenSeed, draft: f.node3 }),
      (err) => {
        assert.ok(err instanceof AiError);
        assert.equal(err.status, 422);
        assert.equal(err.code, 'AI_UPSTREAM_INVALID');
        assert.equal(err.detail.upstream, 'node2');
        return true;
      }
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('refineStage node4：只精修 tasks，commits/evidence/blockedDecisions/manualLinks 原样保留', async () => {
  const { f } = seedFixture();
  const refinedTasks = [
    clone(f.node4.tasks[0]),
    clone(f.node4.tasks[1]),
    clone(f.node4.tasks[2]),
    { id: 'T-104', module: 'MOD-21', title: '开团接口的库存校验', est: 3, risk: 'medium', state: 'planned', scope: ['src/groups/**'], contractIds: ['API-02'], dependsOn: ['T-102'] },
  ];
  refinedTasks[0].state = 'merged';
  const stub = stubDeepSeek([JSON.stringify({ tasks: refinedTasks })]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-refine-key' }, async () => {
      const result = await refineStage({ node: 'node4', idea: f.node1.idea, seed: f, draft: f.node4 });

      assert.deepEqual(result.draft.commits, f.node4.commits, 'commits 必须原样保留');
      assert.deepEqual(result.draft.evidence, f.node4.evidence, 'evidence 必须原样保留');
      assert.deepEqual(result.draft.blockedDecisions, f.node4.blockedDecisions);
      assert.deepEqual(result.draft.manualLinks, f.node4.manualLinks);

      assert.equal(result.draft.tasks.length, 4);
      assert.equal(result.draft.tasks.find((t) => t.id === 'T-101').state, 'merged', '已有任务状态应保留');
      assert.equal(result.draft.tasks.find((t) => t.id === 'T-104').contractIds[0], 'API-02');
      assert.deepEqual(validateNode4(result.draft, f.node1, f.node3).errors, []);

      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /基准版节点三/);
      assert.match(user, /只包含 tasks/);
    });
  } finally {
    stub.restore();
  }
});

test('refineStage node4：AI 返回的非法任务会被拒（est 不在档位），重试后仍非法抛 422', async () => {
  const { f } = seedFixture();
  const badTasks = clone(f.node4.tasks);
  badTasks[0].est = 4;
  const stub = stubDeepSeek([JSON.stringify({ tasks: badTasks }), JSON.stringify({ tasks: badTasks })]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-refine-key' }, async () => {
      await assert.rejects(
        () => refineStage({ node: 'node4', idea: f.node1.idea, seed: f, draft: f.node4 }),
        (err) => {
          assert.ok(err instanceof AiError);
          assert.equal(err.status, 422);
          assert.equal(err.code, 'AI_VALIDATION');
          assert.equal(err.detail.attempts, 2);
          assert.ok(err.detail.errors.some((e) => /est/.test(e) && /T-101/.test(e)));
          return true;
        }
      );
    });
    assert.equal(stub.calls.length, 2);
  } finally {
    stub.restore();
  }
});

test('validateNode4：唯一 ID / module 引用 / est / risk / state / 事实引用都能被拒', () => {
  const { f } = seedFixture();
  const bad = clone(f.node4);
  bad.tasks[0].id = 'T-102'; // 与第二条重复
  bad.tasks[1].module = 'MOD-999';
  bad.tasks[1].est = 4;
  bad.tasks[1].risk = 'critical';
  bad.tasks[1].state = 'unknown';
  bad.evidence[0].task = 'T-999';

  const result = validateNode4(bad, f.node1, f.node3);
  const joined = result.errors.join('\n');
  assert.match(joined, /重复/);
  assert.match(joined, /MOD-999/);
  assert.match(joined, /est/);
  assert.match(joined, /risk/);
  assert.match(joined, /state/);
  assert.match(joined, /T-999/);
});

test('validateNode4：合法的任务清单通过（含跨模块任务用「—」），并能接入 report 自检', () => {
  const { f, v1, v2, v3 } = seedFixture();
  const result = validateNode4(f.node4, v1.node, v3.node);
  assert.deepEqual(result.errors, []);

  const seed = {
    schemaVersion: 1,
    project: { id: 'prj_refine_fixture', name: 'refine fixture', release: 'v0.1', generatedAt: '2026-12-04T10:00:00+08:00', note: 'test' },
    node1: v1.node,
    node2: v2.node,
    node3: v3.node,
    node4: result.node,
  };
  assert.deepEqual(checkReferences(makeProject(seed)), []);
  const report = buildReport(seed);
  assert.equal(report.stages[0].ok, true);
  assert.equal(report.stages[1].ok, true);
  assert.equal(report.stages[2].ok, true);
});
