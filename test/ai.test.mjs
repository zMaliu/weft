// AI 生成层的离线测试：不打网络、不读 .env、不打印凭据。
// 覆盖四件事：
//   1) 校验器的通过/失败（ID 规范、唯一、引用、字段非空、数量区间、判据）；
//   2) 澄清问题未答 → 待确认项的强制映射；
//   3) generate 的重试路径（用 stub fetch，不上网）与 usage 累计；
//   4) assembleProject 的判据自检（节点一~三 ok、节点四因 N4-1 缺证据而 not ok）。

import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import { buildReport } from '../src/report.mjs';
import { makeProject, checkReferences } from '../src/spec/model.mjs';
import { AI_MODEL, aiStatus, generateNode1, generateNode2, AiError, assembleProject } from '../src/ai/index.mjs';
import { validateNode1, validateNode2, validateNode3 } from '../src/ai/validate.mjs';
import { parseJsonObject } from '../src/ai/client.mjs';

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

// 固定 fixture：一个能被节点一~三判据接受的「邻里团购」最小规格。
function fixture() {
  const node1 = {
    idea: '邻里团购小程序：团长开团，邻居下单，到店自提',
    clarifications: [
      { id: 'Q1', q: '这个产品给谁用？', a: '小区居民下单，团长是社区店主', answered: true },
      { id: 'Q2', q: '需要在线支付吗？', a: '需要，微信支付', answered: true },
      { id: 'Q3', q: '有食品经营合规与发票要求吗？', a: '', answered: false },
    ],
    modules: [
      { id: 'MOD-1', level: 1, name: '用户与认证', responsibility: '小程序用户身份与登录态', depend: [] },
      { id: 'MOD-2', level: 1, name: '团购与订单', responsibility: '开团、下单、支付与履约', depend: ['MOD-1'] },
      { id: 'MOD-11', parent: 'MOD-1', level: 2, name: '微信登录', responsibility: 'code2Session 换取 openid 并签发会话', inScope: ['静默登录'], outOfScope: ['手机号'], estimate: 3, risk: 'medium' },
      { id: 'MOD-21', parent: 'MOD-2', level: 2, name: '开团与档期', responsibility: '创建团购并设置截单时间', inScope: ['创建团购'], outOfScope: ['自动选品'], estimate: 5, risk: 'low' },
      { id: 'MOD-22', parent: 'MOD-2', level: 2, name: '下单与库存', responsibility: '下单扣减库存且保证不超卖', inScope: ['下单'], outOfScope: ['分仓库存'], estimate: 8, risk: 'high' },
    ],
    decisions: [
      {
        id: 'ADR-001',
        question: '超卖保护用哪种并发控制？',
        chosen: '数据库乐观锁（version 列）',
        alternatives: ['Redis 预扣库存'],
        rationale: '峰值 50 单/分钟，乐观锁足够且少一套分布式一致性要维护',
        decidedBy: 'AI 初稿 · 待确认',
        at: '2026-12-04T10:00:00+08:00',
      },
    ],
    mvpSlice: {
      version: 'v0.1',
      included: ['MOD-11', 'MOD-21', 'MOD-22'],
      deferred: [{ module: 'MOD-42', to: 'v0.2', reason: '订阅消息不影响主流程' }],
      rejectedCandidates: [{ idea: '购物车', reason: '一次只买 1–2 件，购物车是多余复杂度' }],
    },
    openQuestions: [],
  };

  const node2 = {
    scenarios: [
      {
        id: 'SC-001', module: 'MOD-11', title: '微信一键登录', kind: 'happy', priority: 'P0', source: 'generated',
        silent: true, silentReason: '授权被拒绝是默认概率事件，但很容易被当成异常忽略',
        given: ['用户已在小程序内且未登录'], when: ['点击微信登录并同意授权'],
        then: [{ id: 'AC-001', statement: '3 秒内返回 200，响应体含 sessionToken 与 userId', verifiable: 'automated' }],
      },
      {
        id: 'SC-002', module: 'MOD-21', title: '浏览进行中的团购列表', kind: 'happy', priority: 'P1', source: 'generated',
        given: ['存在 3 个进行中团购'], when: ['进入首页'],
        then: [{ id: 'AC-002', statement: '只返回未截单团购，按截单时间升序', verifiable: 'manual' }],
      },
      {
        id: 'SC-003', module: 'MOD-22', title: '并发下单不超卖', kind: 'error', priority: 'P0', source: 'generated',
        silent: true, silentReason: '小规模测试永远发现不了，上线第一个高峰就爆',
        given: ['团购剩余库存为 1'], when: ['两个用户在同一秒各自提交 1 份订单'],
        then: [{ id: 'AC-003', statement: '恰好 1 单成功，另 1 单返回 409 且库存回到 0（不为负）', verifiable: 'automated' }],
      },
      {
        id: 'SC-004', module: 'MOD-11', title: '登录态过期后静默续期', kind: 'edge', priority: 'P1', source: 'generated',
        silent: true, silentReason: '用户不会主动想到 token 过期，但它是线上投诉第一名',
        given: ['sessionToken 已过期，refreshToken 仍有效'], when: ['打开任意需要登录的页面'],
        then: [{ id: 'AC-004', statement: '自动用 refreshToken 换新 token，用户无感知', verifiable: 'automated' }],
      },
    ],
    exemptions: [],
    rejectedCandidates: [],
  };

  const node3 = {
    contracts: [
      {
        id: 'API-01', method: 'POST', path: '/v1/auth/wechat/login', module: 'MOD-11', version: '1.0.0',
        scenarios: ['SC-001'], idempotent: true, errors: ['WECHAT_CODE_INVALID'], breaking: false,
        note: 'code2Session 换取 openid；幂等键=code',
      },
      {
        id: 'API-02', method: 'GET', path: '/v1/groups', module: 'MOD-21', version: '1.0.0',
        scenarios: ['SC-002'], idempotent: true, errors: [], breaking: false,
        note: '进行中团购列表',
      },
      {
        id: 'API-03', method: 'POST', path: '/v1/orders', module: 'MOD-22', version: '1.2.0',
        scenarios: ['SC-003'], idempotent: true, errors: ['STOCK_NOT_ENOUGH'], breaking: true,
        breakingNote: '1.2.0 新增必填 pickupPointId，属于破坏性变更',
        note: '下单；幂等键=Idempotency-Key',
      },
    ],
  };

  return { node1, node2, node3 };
}

function validatedFixture() {
  const f = fixture();
  const v1 = validateNode1(f.node1, { idea: f.node1.idea });
  assert.deepEqual(v1.errors, [], 'fixture 节点一应通过校验');
  const v2 = validateNode2(f.node2, v1.node);
  assert.deepEqual(v2.errors, [], 'fixture 节点二应通过校验');
  const v3 = validateNode3(f.node3, v1.node, v2.node);
  assert.deepEqual(v3.errors, [], 'fixture 节点三应通过校验');
  return { f, v1, v2, v3 };
}

test('aiStatus：只返回配置状态，不含 key；未配置时为 false', async () => {
  await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-not-a-real-key', DEEPSEEK_BASE: undefined, DEEPSEEK_MODEL: undefined }, () => {
    const status = aiStatus();
    assert.deepEqual(Object.keys(status).sort(), ['base', 'configured', 'model']);
    assert.equal(status.configured, true);
    assert.equal(status.base, 'https://api.deepseek.com');
    assert.equal(status.model, 'deepseek-chat');
    assert.ok(!JSON.stringify(status).includes('deepseek-fixture-not-a-real-key'), 'aiStatus 不得泄露 key');
  });

  await withEnv({ DEEPSEEK_API_KEY: undefined }, () => {
    assert.equal(aiStatus().configured, false);
  });

  assert.equal(typeof AI_MODEL, 'string');
  assert.ok(AI_MODEL.length > 0);
});

test('未配置凭据：generateNode1 抛 AiError(503)，且一次网络都不发', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => {
    calls += 1;
    throw new Error('测试禁止网络');
  };
  try {
    await withEnv({ DEEPSEEK_API_KEY: undefined }, async () => {
      await assert.rejects(
        () => generateNode1({ idea: '做一个邻里团购小程序' }),
        (err) => {
          assert.ok(err instanceof AiError);
          assert.equal(err.status, 503);
          assert.equal(err.code, 'AI_NOT_CONFIGURED');
          assert.ok(err.detail && typeof err.detail === 'object');
          return true;
        }
      );
    });
    assert.equal(calls, 0, '未配置时不应调用 fetch');
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('空 idea：generateNode1 抛 AiError(400)，不发请求', async () => {
  await assert.rejects(
    () => generateNode1({ idea: '   ' }),
    (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_IDEA_REQUIRED'
  );
});

test('严格 JSON 解析：接受 JSON 与围栏 JSON，拒绝非对象与坏 JSON', () => {
  const fence = '\x60\x60\x60';
  assert.deepEqual(parseJsonObject('{"a":1}'), { a: 1 });
  assert.deepEqual(parseJsonObject(fence + 'json\n{"a":1}\n' + fence), { a: 1 });
  assert.throws(
    () => parseJsonObject('not json'),
    (err) => err instanceof AiError && err.code === 'AI_BAD_JSON'
  );
  assert.throws(
    () => parseJsonObject('[1,2]'),
    (err) => err instanceof AiError && err.code === 'AI_BAD_JSON'
  );
});

test('节点一：fixture 通过校验，且未回答的澄清问题被强制映射为待确认项', () => {
  const { f } = validatedFixture();
  const result = validateNode1(f.node1, { idea: f.node1.idea });

  const open = result.node.openQuestions.find((q) => q.from === 'Q3');
  assert.ok(open, '未回答的 Q3 必须进入 openQuestions');
  assert.equal(open.status, 'open');
  assert.ok(open.question.length > 0);

  const unanswered = result.node.clarifications.filter((c) => !c.answered).map((c) => c.id).sort();
  const mapped = result.node.openQuestions.map((q) => q.from).filter(Boolean).sort();
  assert.deepEqual(mapped, unanswered, '每条未答澄清问题都必须有对应的待确认项');
});

test('节点一：澄清→待确认映射是幂等的（重复校验不重复生成）', () => {
  const f = fixture();
  const first = validateNode1(f.node1, { idea: f.node1.idea });
  const second = validateNode1(first.node, { idea: f.node1.idea });
  assert.deepEqual(second.errors, []);
  assert.equal(second.node.openQuestions.length, first.node.openQuestions.length);
});

test('节点一：校验能指出具体违规（点数档位 / ID 重复 / 悬空依赖）', () => {
  const f = fixture();
  const bad = clone(f.node1);
  bad.modules.find((m) => m.id === 'MOD-11').estimate = 4;
  bad.modules.push(clone(bad.modules.find((m) => m.id === 'MOD-21')));
  bad.modules[0].depend = ['MOD-999'];

  const result = validateNode1(bad, { idea: bad.idea });
  assert.ok(result.errors.length > 0);
  const joined = result.errors.join('\n');
  assert.match(joined, /estimate/);
  assert.match(joined, /MOD-21/);
  assert.match(joined, /MOD-999/);
});

test('节点二：fixture 通过校验', () => {
  const { v2 } = validatedFixture();
  assert.equal(v2.node.scenarios.length, 4);
  const ids = v2.node.scenarios.map((s) => s.id).sort();
  assert.deepEqual(ids, ['SC-001', 'SC-002', 'SC-003', 'SC-004']);
});

test('节点二：P0 场景缺少 automated 验收标准时被拒绝', () => {
  const { f, v1 } = validatedFixture();
  const bad = clone(f.node2);
  bad.scenarios[0].then[0].verifiable = 'manual';

  const result = validateNode2(bad, v1.node);
  assert.ok(result.errors.some((e) => /P0 场景至少需要 1 条 automated/.test(e)));
});

test('节点二：缺失场景的 v0.1 模块自动补 N2-3 豁免（AI 初稿待补 · 待签字）', () => {
  const { f, v1 } = validatedFixture();
  const bad = clone(f.node2);
  bad.scenarios = bad.scenarios.filter((s) => s.id !== 'SC-002');

  const result = validateNode2(bad, v1.node);
  assert.deepEqual(result.errors, [], '自动豁免后节点二应通过：' + result.errors.join('；'));
  const exemption = result.node.exemptions.find((e) => e.module === 'MOD-21' && e.gate === 'N2-3');
  assert.ok(exemption, 'MOD-21 应被自动补豁免');
  assert.match(exemption.reason, /AI 初稿待补/);
  assert.equal(exemption.confirmedBy, 'AI 初稿 · 待签字');
  assert.ok(!Number.isNaN(Date.parse(exemption.at)));
});

test('节点二：场景挂到不存在的模块时被拒绝', () => {
  const { f, v1 } = validatedFixture();
  const bad = clone(f.node2);
  bad.scenarios[0].module = 'MOD-99';
  const result = validateNode2(bad, v1.node);
  assert.ok(result.errors.some((e) => /MOD-99/.test(e)));
});

test('节点三：fixture 通过校验', () => {
  const { v3 } = validatedFixture();
  assert.equal(v3.node.contracts.length, 3);
});

test('节点三：写接口非幂等 / 破坏性变更缺说明 / P0 场景未被契约承载 都会失败', () => {
  const { f, v1, v2 } = validatedFixture();

  const badIdempotent = clone(f.node3);
  badIdempotent.contracts.find((c) => c.id === 'API-01').idempotent = false;
  const r1 = validateNode3(badIdempotent, v1.node, v2.node);
  assert.ok(r1.errors.some((e) => /idempotent/.test(e)));

  const badBreaking = clone(f.node3);
  delete badBreaking.contracts.find((c) => c.id === 'API-03').breakingNote;
  const r2 = validateNode3(badBreaking, v1.node, v2.node);
  assert.ok(r2.errors.some((e) => /breakingNote/.test(e)));

  const uncovered = clone(f.node3);
  uncovered.contracts = uncovered.contracts.filter((c) => c.id !== 'API-03');
  const r3 = validateNode3(uncovered, v1.node, v2.node);
  assert.ok(r3.errors.some((e) => /P0 场景没有被任何契约承载/.test(e) && /SC-003/.test(e)));
});

test('assembleProject：生成 schemaVersion:1 的 seed，node4 全空，project.id 来自 name', () => {
  const { f } = validatedFixture();
  const seed = assembleProject({ idea: f.node1.idea, name: 'Linli AI', node1: f.node1, node2: f.node2, node3: f.node3 });

  assert.equal(seed.schemaVersion, 1);
  assert.equal(seed.project.id, 'prj_linli-ai');
  assert.equal(seed.project.name, 'Linli AI');
  assert.ok(!Number.isNaN(Date.parse(seed.project.generatedAt)), 'generatedAt 应是合法时间');
  assert.match(seed.project.note, /未经人工签字/);
  assert.deepEqual(seed.node4, { tasks: [], commits: [], evidence: [], blockedDecisions: [], manualLinks: [] });
  assert.deepEqual(seed.node1.openQuestions.map((q) => q.from), ['Q3']);
});

test('assembleProject：判据自检通过（节点一~三 ok，节点四因 N4-1 缺证据而 not ok）', () => {
  const { f } = validatedFixture();
  const seed = assembleProject({ idea: f.node1.idea, name: '邻里团购', node1: f.node1, node2: f.node2, node3: f.node3 });

  const report = buildReport(seed);
  assert.equal(report.stages[0].ok, true, '节点一应通过');
  assert.equal(report.stages[1].ok, true, '节点二应通过');
  assert.equal(report.stages[2].ok, true, '节点三应通过');
  assert.equal(report.stages[3].ok, false, '节点四不应通过（AI 初稿没有证据）');
  assert.ok(report.stages[3].failed.includes('N4-1'), '节点四应卡在 N4-1 缺证据');
  assert.equal(report.currentNode, 'node4');
  assert.equal(report.integrity.ok, true);
});

test('assembleProject：checkReferences 必须干净（无悬空引用）', () => {
  const { f } = validatedFixture();
  const seed = assembleProject({ idea: f.node1.idea, name: '邻里团购', node1: f.node1, node2: f.node2, node3: f.node3 });
  assert.deepEqual(checkReferences(makeProject(seed)), []);
});

test('assembleProject：缺 name 抛 400，数据不合法抛 422（均为 AiError 且带 detail）', () => {
  const { f } = validatedFixture();
  assert.throws(
    () => assembleProject({ idea: f.node1.idea, name: '   ', node1: f.node1, node2: f.node2, node3: f.node3 }),
    (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_NAME_REQUIRED'
  );

  const badNode1 = clone(f.node1);
  badNode1.modules.find((m) => m.id === 'MOD-11').estimate = 4;
  assert.throws(
    () => assembleProject({ idea: f.node1.idea, name: '邻里团购', node1: badNode1, node2: f.node2, node3: f.node3 }),
    (err) => err instanceof AiError && err.status === 422 && Array.isArray(err.detail.errors) && err.detail.errors.length > 0
  );
});

test('assembleProject：重复组装不重复生成遗漏项（幂等）', () => {
  const { f } = validatedFixture();
  const seed1 = assembleProject({ idea: f.node1.idea, name: 'Linli AI', node1: f.node1, node2: f.node2, node3: f.node3 });
  const seed2 = assembleProject({ idea: f.node1.idea, name: 'Linli AI', node1: f.node1, node2: f.node2, node3: f.node3 });
  assert.equal(seed1.project.id, seed2.project.id);
  assert.equal(seed1.node1.openQuestions.length, seed2.node1.openQuestions.length);
  assert.equal(seed1.node2.exemptions.length, seed2.node2.exemptions.length);
});

test('generateNode2：节点一不合法时直接 422，不发网络请求', async () => {
  const f = fixture();
  const bad = clone(f.node1);
  bad.modules.find((m) => m.id === 'MOD-11').estimate = 4;

  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; throw new Error('测试禁止网络'); };
  try {
    await assert.rejects(
      () => generateNode2({ idea: f.node1.idea, node1: bad }),
      (err) => err instanceof AiError && err.status === 422 && err.code === 'AI_NODE1_INVALID'
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// 用 stub fetch 验证「校验失败 → 带上错误重试一次」的完整路径（不联网）。
function stubDeepSeek(responses) {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = async () => {
    const content = responses[Math.min(calls, responses.length - 1)];
    calls += 1;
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
    restore() { globalThis.fetch = realFetch; },
  };
}

test('generateNode1：第一次输出不合法时带着错误重试一次，usage 累计两次', async () => {
  const f = fixture();
  const stub = stubDeepSeek(['{"modules":[]}', JSON.stringify(f.node1)]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-retry-key' }, async () => {
      const result = await generateNode1({ idea: f.node1.idea });
      assert.equal(stub.calls, 2, '应恰好请求两次（原始 + 一次修复）');
      assert.equal(result.node1.modules.length, 5);
      assert.deepEqual(result.usage, { promptTokens: 20, completionTokens: 40, totalTokens: 60 });
      assert.equal(result.model, 'deepseek-chat');
      assert.ok(!JSON.stringify(result).includes('deepseek-fixture-retry-key'), '结果不得泄露 key');
    });
  } finally {
    stub.restore();
  }
});

test('generateNode1：两次输出都不合法时抛 AiError(422)，detail 带具体错误', async () => {
  const stub = stubDeepSeek(['{"modules":[]}', '{"modules":[]}']);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-retry-key' }, async () => {
      await assert.rejects(
        () => generateNode1({ idea: '做一个邻里团购小程序' }),
        (err) => {
          assert.ok(err instanceof AiError);
          assert.equal(err.status, 422);
          assert.equal(err.code, 'AI_VALIDATION');
          assert.equal(err.detail.attempts, 2);
          assert.ok(Array.isArray(err.detail.errors) && err.detail.errors.length > 0);
          return true;
        }
      );
    });
    assert.equal(stub.calls, 2);
  } finally {
    stub.restore();
  }
});
