// v2 AI 离线测试：不打网络、不读 .env、不打印凭据。
// 覆盖五个函数的 schema 校验通过/失败、失败重试一次（带具体错误）、输入守卫与 round 收敛规则。

import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';

import {
  askClarify,
  summarize,
  generateFramework,
  refineFramework,
  adviseProgress,
  validateIdea,
  generateArchitecture,
  refineArchitecture,
  analyzeRepository,
  generateScaffold,
  reviewCode,
  assignTasks,
  planTasks,
  suggestScenarios,
  suggestChecklists,
  askIdea,
  validateAskIdeaQuestions,
  validateScenarioSuggestions,
  validateChecklistSuggestions,
  validateAssignments,
  validatePlannedTasks,
  validateScaffold,
  validateReview,
  SCAFFOLD_LIMITS,
  validateClarify,
  validateSummary,
  validateFramework,
  validateAdvice,
  validateIdeaAnalysis,
  validateArchitecture,
  validateRepositoryAnalysis,
  AiError,
} from '../src/ai/v2.mjs';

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

// 记录请求体，便于断言 prompt 带上了想法 / 画像 / 现有框架 / 人类补充要求。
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

function fixtureSummary() {
  return {
    users: '社区团长与邻居',
    goal: '让团长能开团、邻居能下单到店自提',
    inScope: ['开团', '下单', '微信支付', '到店核销'],
    outOfScope: ['线上退款', '多团长分账'],
    constraints: ['两周上线', '一人全职开发'],
    success: ['开团到自提全流程跑通', '支付回调不重复扣库存'],
  };
}

function fixtureFramework() {
  return {
    modules: [
      { id: 'M1', name: '用户与登录', responsibility: '用户身份与登录态', outOfScope: ['企业账号'] },
      { id: 'M2', name: '团购与下单', responsibility: '开团、下单与库存', outOfScope: ['自动选品'] },
      { id: 'M3', name: '支付与核销', responsibility: '支付、核销与通知', outOfScope: ['退款分账'] },
    ],
    tech: [
      { name: '微信小程序', why: '邻居都在微信里，不用另装 App' },
      { name: 'Node.js + SQLite', why: '两周上线、一人开发，单机够用' },
    ],
    interfaces: [
      { id: 'I1', module: 'M1', name: '微信登录', method: 'POST', path: '/api/login', request: 'code', response: 'token' },
      { id: 'I2', module: 'M2', name: '创建团购', method: 'POST', path: '/api/groups', request: 'title, price, stock', response: 'groupId' },
      { id: 'I3', module: 'M2', name: '团购列表', method: 'GET', path: '/api/groups', request: '无', response: 'groups 数组' },
    ],
    tasks: [
      { id: 'T1', module: 'M1', title: '实现微信登录', estimate: 3, status: 'todo', blocker: '' },
      { id: 'T2', module: 'M2', title: '实现开团接口', estimate: 5, status: 'todo', blocker: '' },
      { id: 'T3', module: 'M2', title: '做团购列表页', estimate: 3, status: 'todo', blocker: '' },
      { id: 'T4', module: 'M3', title: '接入微信支付', estimate: 8, status: 'todo', blocker: '需要商户号' },
      { id: 'T5', module: 'M3', title: '做核销流程', estimate: 5, status: 'todo', blocker: '' },
    ],
  };
}

function fixtureClarify() {
  return {
    questions: [
      { id: 'Q1', q: '这个产品最核心的一步是什么？', why: '决定 v0.1 先做哪条链路', options: ['团长开团', '邻居下单'] },
      { id: 'Q2', q: 'v0.1 明确不做什么？', why: '不划边界会一直加需求', options: ['不做退款', '不做多团长'] },
      { id: 'Q3', q: '上线前有什么必须满足的硬条件？', why: '合规/账号问题会卡住上线', options: ['食品资质', '支付商户号'] },
    ],
    done: false,
    note: '还缺退款流程与上线时间',
  };
}

function fixtureAdvice() {
  return {
    advice: {
      items: ['先找 3 位邻居走一遍开团到自提', '确认食品合规要求再开第一团', '把支付沙箱流程跑通'],
      risks: ['食品合规没确认，可能上不了线'],
    },
  };
}

// ────────────── 校验器 ──────────────

test('validateClarify：合法问题通过；不足 3 条 / 缺 why / 选项不足 / 重复旧问题都会失败', () => {
  const ok = validateClarify(fixtureClarify(), { round: 1, previous: [] });
  assert.deepEqual(ok.errors, []);

  const bad = fixtureClarify();
  bad.questions = [
    { id: 'Q1', q: '重复问题', why: '', options: ['只有一个'] },
    { id: 'Q1', q: '重复问题', why: '理由', options: ['A', 'B'] },
  ];
  const r = validateClarify(bad, { round: 1, previous: [{ q: '重复问题', a: '已经回答过' }] });
  const joined = r.errors.join(' | ');
  assert.match(joined, /数量/);
  assert.match(joined, /why/);
  assert.match(joined, /options/);
  assert.match(joined, /重复/);
  assert.match(joined, /不要重复已经问过的问题/);
});

test('validateClarify：第 8 轮强制 done=true 且 questions=[]', () => {
  const r = validateClarify(fixtureClarify(), { round: 8, previous: [] });
  assert.deepEqual(r.errors, []);
  assert.equal(r.node.done, true);
  assert.deepEqual(r.node.questions, []);

  const early = validateClarify({ questions: [], done: true, note: '够了' }, { round: 2, previous: [] });
  assert.deepEqual(early.errors, []);
});

test('validateSummary：画像字段齐全通过；缺 users/goal、数组超量失败', () => {
  const ok = validateSummary({ summary: fixtureSummary() });
  assert.deepEqual(ok.errors, []);

  const bad = fixtureSummary();
  bad.users = '';
  bad.goal = '   ';
  bad.inScope = ['1', '2', '3', '4', '5', '6'];
  bad.outOfScope = [];
  const r = validateSummary(bad);
  const joined = r.errors.join(' | ');
  assert.match(joined, /users/);
  assert.match(joined, /goal/);
  assert.match(joined, /inScope/);
  assert.match(joined, /outOfScope/);
});

test('validateFramework：合法框架通过；数量 / 引用 / method / path / status / estimate 都能被拒', () => {
  const ok = validateFramework({ framework: fixtureFramework() });
  assert.deepEqual(ok.errors, []);

  const bad = fixtureFramework();
  bad.modules = bad.modules.slice(0, 2);
  bad.interfaces[0].module = 'M999';
  bad.interfaces[1].method = 'FETCH';
  bad.interfaces[2].path = 'api/groups';
  bad.tasks[0].status = 'done';
  bad.tasks[1].estimate = 4;
  bad.tasks[0].id = 'T2';
  const r = validateFramework({ framework: bad });
  const joined = r.errors.join(' | ');
  assert.match(joined, /modules: 数量/);
  assert.match(joined, /M999/);
  assert.match(joined, /method/);
  assert.match(joined, /path/);
  assert.match(joined, /status/);
  assert.match(joined, /estimate/);
  assert.match(joined, /重复（T2）/);
});

test('validateAdvice：3~5 条建议 + 0~3 条风险通过；数量与空句失败', () => {
  const ok = validateAdvice(fixtureAdvice());
  assert.deepEqual(ok.errors, []);

  const bad = { advice: { items: ['只有一条'], risks: ['1', '2', '3', '4'] } };
  const r = validateAdvice(bad);
  const joined = r.errors.join(' | ');
  assert.match(joined, /advice.items/);
  assert.match(joined, /advice.risks/);
});

// ────────────── askClarify ──────────────

test('askClarify：合法输出原样返回，prompt 带上想法/轮次/历史回答', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixtureClarify())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await askClarify({ idea: '做一个邻里团购小程序', name: '邻里团购', round: 1, previous: [{ q: '给谁用？', a: '团长与邻居' }] });
      assert.deepEqual(Object.keys(result).sort(), ['done', 'note', 'questions']);
      assert.equal(result.questions.length, 3);
      assert.equal(result.done, false);
      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /邻里团购/);
      assert.match(user, /第 1 轮/);
      assert.match(user, /团长与邻居/);
      assert.ok(!JSON.stringify(result).includes('deepseek-fixture-v2-key'));
    });
  } finally {
    stub.restore();
  }
});

test('askClarify：第 8 轮即使模型还想追问，也强制 done=true 且 questions=[]', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixtureClarify())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await askClarify({ idea: '想法', round: 8, previous: [] });
      assert.equal(stub.calls.length, 1);
      assert.equal(result.done, true);
      assert.deepEqual(result.questions, []);
    });
  } finally {
    stub.restore();
  }
});

test('askClarify：第一次输出不合法 → 带错误重试一次；两次都不合法 → AiError(422)', async () => {
  const broken = { questions: [{ id: 'Q1', q: '只有一个问题', why: '理由', options: ['A', 'B'] }], done: false, note: '' };
  const stub = stubDeepSeek([JSON.stringify(broken), JSON.stringify(fixtureClarify())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await askClarify({ idea: '想法', round: 1, previous: [] });
      assert.equal(stub.calls.length, 2);
      assert.equal(result.questions.length, 3);
      const retryUser = stub.messages(1).slice(-1)[0].content;
      assert.match(retryUser, /没有通过校验/);
      assert.match(retryUser, /数量/);
    });
  } finally {
    stub.restore();
  }

  const alwaysBroken = stubDeepSeek([JSON.stringify(broken), JSON.stringify(broken)]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await assert.rejects(
        () => askClarify({ idea: '想法', round: 1, previous: [] }),
        (err) => {
          assert.ok(err instanceof AiError);
          assert.equal(err.status, 422);
          assert.equal(err.code, 'AI_VALIDATION');
          assert.equal(err.detail.attempts, 2);
          assert.ok(err.detail.errors.length > 0);
          return true;
        }
      );
    });
    assert.equal(alwaysBroken.calls.length, 2);
  } finally {
    alwaysBroken.restore();
  }
});

// ────────────── summarize ──────────────

test('summarize：合法画像返回 {summary}，prompt 带上问答', async () => {
  const stub = stubDeepSeek([JSON.stringify({ summary: fixtureSummary() })]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await summarize({ idea: '做一个邻里团购小程序', name: '邻里团购', qa: [{ q: '给谁用？', a: '团长与邻居' }] });
      assert.deepEqual(Object.keys(result), ['summary']);
      assert.equal(result.summary.users, '社区团长与邻居');
      assert.equal(result.summary.inScope.length, 4);
      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /团长与邻居/);
    });
  } finally {
    stub.restore();
  }
});

test('summarize：画像不合法两次 → AiError(422) 带具体错误', async () => {
  const broken = JSON.stringify({ summary: { users: '', goal: '', inScope: [], outOfScope: [], constraints: [], success: [] } });
  const stub = stubDeepSeek([broken, broken]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await assert.rejects(
        () => summarize({ idea: '想法', qa: [] }),
        (err) => err instanceof AiError && err.status === 422 && err.code === 'AI_VALIDATION' &&
          err.detail.errors.some((e) => /users/.test(e))
      );
    });
    assert.equal(stub.calls.length, 2);
  } finally {
    stub.restore();
  }
});

// ────────────── generateFramework / refineFramework ──────────────

test('generateFramework：合法框架返回 {framework}，prompt 带上画像与人类补充要求', async () => {
  const stub = stubDeepSeek([JSON.stringify({ framework: fixtureFramework() })]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await generateFramework({ idea: '做一个邻里团购小程序', summary: fixtureSummary(), instruction: '不要做购物车' });
      assert.deepEqual(Object.keys(result), ['framework']);
      assert.equal(result.framework.modules.length, 3);
      assert.equal(result.framework.tasks.length, 5);
      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /需求画像/);
      assert.match(user, /不要做购物车/);
    });
  } finally {
    stub.restore();
  }
});

test('generateFramework：非法框架两次 → AiError(422)，detail.errors 指向具体字段', async () => {
  const bad = fixtureFramework();
  bad.modules = bad.modules.slice(0, 2);
  bad.tasks[0].status = 'done';
  const broken = JSON.stringify({ framework: bad });
  const stub = stubDeepSeek([broken, broken]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await assert.rejects(
        () => generateFramework({ idea: '想法', summary: fixtureSummary() }),
        (err) => err instanceof AiError && err.status === 422 && err.code === 'AI_VALIDATION' &&
          err.detail.errors.some((e) => /modules: 数量/.test(e)) &&
          err.detail.errors.some((e) => /status/.test(e))
      );
    });
    assert.equal(stub.calls.length, 2);
  } finally {
    stub.restore();
  }
});

test('refineFramework：返回精修后的完整框架，prompt 带上现有框架（保留 ID）', async () => {
  const refined = fixtureFramework();
  refined.modules.push({ id: 'M4', name: '通知提醒', responsibility: '支付成功与自提提醒', outOfScope: ['短信'] });
  refined.interfaces.push({ id: 'I4', module: 'M4', name: '发送提醒', method: 'POST', path: '/api/notify', request: 'orderId', response: 'ok' });
  refined.tasks.push({ id: 'T6', module: 'M4', title: '接入订阅消息', estimate: 3, status: 'todo', blocker: '' });

  const stub = stubDeepSeek([JSON.stringify({ framework: refined })]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await refineFramework({ idea: '想法', summary: fixtureSummary(), framework: fixtureFramework(), instruction: '加上到店提醒' });
      assert.equal(result.framework.modules.length, 4);
      assert.deepEqual(result.framework.modules.slice(0, 3).map((m) => m.id), ['M1', 'M2', 'M3']);
      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /现有框架/);
      assert.match(user, /M1/);
      assert.match(user, /加上到店提醒/);
    });
  } finally {
    stub.restore();
  }
});

// ────────────── adviseProgress ──────────────

test('adviseProgress：合法建议返回 {advice}，prompt 带上画像与框架', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixtureAdvice())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await adviseProgress({ idea: '想法', summary: fixtureSummary(), framework: fixtureFramework() });
      assert.deepEqual(Object.keys(result), ['advice']);
      assert.equal(result.advice.items.length, 3);
      assert.equal(result.advice.risks.length, 1);
      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /需求画像/);
      assert.match(user, /当前框架/);
    });
  } finally {
    stub.restore();
  }
});

test('adviseProgress：建议不足 3 条两次 → AiError(422)', async () => {
  const broken = JSON.stringify({ advice: { items: ['只给一条'], risks: [] } });
  const stub = stubDeepSeek([broken, broken]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await assert.rejects(
        () => adviseProgress({ idea: '想法', summary: fixtureSummary(), framework: fixtureFramework() }),
        (err) => err instanceof AiError && err.status === 422 && err.detail.errors.some((e) => /advice.items/.test(e))
      );
    });
    assert.equal(stub.calls.length, 2);
  } finally {
    stub.restore();
  }
});

// ────────────── 守卫 / 配置 ──────────────

test('输入守卫：空 idea / 非法 round / 缺 summary / 缺 framework 都是 400，不发请求', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; throw new Error('测试禁止网络'); };
  try {
    await assert.rejects(
      () => askClarify({ idea: '   ', round: 1 }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_IDEA_REQUIRED'
    );
    await assert.rejects(
      () => askClarify({ idea: '想法', round: 9 }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_ROUND_INVALID'
    );
    await assert.rejects(
      () => generateFramework({ idea: '想法' }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_SUMMARY_REQUIRED'
    );
    await assert.rejects(
      () => refineFramework({ idea: '想法', summary: fixtureSummary() }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_FRAMEWORK_REQUIRED'
    );
    await assert.rejects(
      () => adviseProgress({ idea: '想法', summary: fixtureSummary() }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_FRAMEWORK_REQUIRED'
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('未配置凭据：503 AI_NOT_CONFIGURED，且一次网络都不发', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; throw new Error('测试禁止网络'); };
  try {
    await withEnv({ DEEPSEEK_API_KEY: undefined }, async () => {
      await assert.rejects(
        () => askClarify({ idea: '想法', round: 1 }),
        (err) => err instanceof AiError && err.status === 503 && err.code === 'AI_NOT_CONFIGURED'
      );
    });
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('v2 校验器与 AiError 都从 v2 模块导出可用', () => {
  for (const fn of [validateClarify, validateSummary, validateFramework, validateAdvice]) {
    assert.equal(typeof fn, 'function');
  }
  assert.equal(typeof AiError, 'function');
  assert.deepEqual(validateSummary({ summary: fixtureSummary() }).errors, []);
});
function fixtureIdeaAnalysis() {
  return {
    analysis: {
      verdict: 'caution',
      summary: '这个想法有真实需求，但食品合规和获客成本决定它能不能做起来。',
      targetUsers: '熟人小区里的团长和邻居',
      suggestedScope: ['团长开团与截单', '邻居下单与到店自提', '微信支付', '核销'],
      notNow: ['线上退款', '多团长分账'],
      risks: ['食品经营合规没确认，可能上不了线', '团长一人维护，订单多起来后服务成本高'],
      reasons: ['邻里团购已有真实使用场景，需求不是编出来的', '团长已有信任关系，获客成本低', '一人开发两周只能做最小闭环'],
      nextSteps: ['先访谈 3 位社区团长，确认开团流程', '用微信群加表格手动跑一次团购验证需求'],
      successSignals: ['3 位团长愿意连续开 2 周团', '复购邻居占比超过一半'],
    },
  };
}

function fixtureArchitecture() {
  return {
    architecture: {
      layers: [
        { name: '入口层', responsibility: '小程序页面与路由', folders: ['src/app'] },
        { name: '业务层', responsibility: '团购、订单与支付规则', folders: ['src/modules'] },
        { name: '数据层', responsibility: '数据库与持久化', folders: ['src/data'] },
      ],
      folders: [
        { path: 'src/app', purpose: '小程序页面与入口' },
        { path: 'src/modules/group', purpose: '团购模块' },
        { path: 'src/modules/order', purpose: '订单模块' },
        { path: 'src/data', purpose: '数据库访问' },
        { path: 'tests', purpose: '端到端测试' },
      ],
      decisions: [
        { question: '为什么按业务模块分目录？', choice: 'src/modules/<模块>', why: '模块边界清晰，方便分工与后续拆分' },
        { question: '为什么先不拆服务？', choice: '单体 + 模块化目录', why: '一人开发两周上线，运维复杂度最低' },
      ],
      status: 'draft',
    },
  };
}

// ────────────── 想法验证 ──────────────

test('validateIdeaAnalysis：合法分析通过；verdict / 必填 / 数组数量错误都能被拒', () => {
  const ok = validateIdeaAnalysis(fixtureIdeaAnalysis());
  assert.deepEqual(ok.errors, []);

  const bad = fixtureIdeaAnalysis().analysis;
  bad.verdict = 'maybe';
  bad.summary = '  ';
  bad.targetUsers = '';
  bad.suggestedScope = ['只有一条'];
  bad.notNow = [];
  bad.risks = ['1', '2', '3', '4', '5'];
  bad.reasons = ['1', '2'];
  bad.nextSteps = ['1', '2', '3', '4', '5'];
  bad.successSignals = ['只有一条'];
  const r = validateIdeaAnalysis({ analysis: bad });
  const joined = r.errors.join(' | ');
  assert.match(joined, /verdict/);
  assert.match(joined, /summary/);
  assert.match(joined, /targetUsers/);
  assert.match(joined, /suggestedScope/);
  assert.match(joined, /notNow/);
  assert.match(joined, /risks/);
  assert.match(joined, /reasons/);
  assert.match(joined, /nextSteps/);
  assert.match(joined, /successSignals/);
});

test('validateIdea：合法输出返回 {analysis}；两次不合法 → AiError(422)', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixtureIdeaAnalysis())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await validateIdea({ idea: '做一个邻里团购小程序', name: '邻里团购' });
      assert.deepEqual(Object.keys(result), ['analysis']);
      assert.equal(result.analysis.verdict, 'caution');
      assert.equal(result.analysis.suggestedScope.length, 4);
      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /邻里团购/);
    });
  } finally {
    stub.restore();
  }

  const broken = JSON.stringify({ analysis: { verdict: 'maybe', summary: '', targetUsers: '' } });
  const badStub = stubDeepSeek([broken, broken]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await assert.rejects(
        () => validateIdea({ idea: '想法' }),
        (err) => err instanceof AiError && err.status === 422 && err.code === 'AI_VALIDATION' &&
          err.detail.errors.some((e) => /verdict/.test(e))
      );
    });
    assert.equal(badStub.calls.length, 2);
  } finally {
    badStub.restore();
  }
});

// ────────────── 代码架构设计 ──────────────

test('validateArchitecture：合法架构通过；数量 / 目录重复或非法 / status 都能被拒', () => {
  const ok = validateArchitecture(fixtureArchitecture());
  assert.deepEqual(ok.errors, []);

  const bad = fixtureArchitecture().architecture;
  bad.layers = bad.layers.slice(0, 1);
  bad.layers[0].folders = [];
  bad.folders = [
    { path: 'src/app', purpose: '入口' },
    { path: 'src/app', purpose: '重复目录' },
    { path: './modules', purpose: '点开头' },
    { path: 'src/bad path', purpose: '有空格' },
  ];
  bad.decisions = bad.decisions.slice(0, 1);
  bad.decisions[0].why = '';
  bad.status = 'done';
  const r = validateArchitecture({ architecture: bad });
  const joined = r.errors.join(' | ');
  assert.match(joined, /layers: 数量/);
  assert.match(joined, /重复（src\/app）/);
  assert.match(joined, /必须以字母开头/);
  assert.match(joined, /不能包含空格/);
  assert.match(joined, /decisions: 数量/);
  assert.match(joined, /status/);
});

test('generateArchitecture：合法输出返回 {architecture}，prompt 带上画像/框架/补充要求', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixtureArchitecture())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await generateArchitecture({
        idea: '做一个邻里团购小程序',
        summary: fixtureSummary(),
        framework: fixtureFramework(),
        instruction: '目录按业务模块分',
      });
      assert.deepEqual(Object.keys(result), ['architecture']);
      assert.equal(result.architecture.layers.length, 3);
      assert.equal(result.architecture.folders.length, 5);
      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /需求画像/);
      assert.match(user, /初步框架/);
      assert.match(user, /目录按业务模块分/);
    });
  } finally {
    stub.restore();
  }
});

test('generateArchitecture：非法架构两次 → AiError(422)，detail 指向具体字段', async () => {
  const bad = fixtureArchitecture().architecture;
  bad.layers = [];
  bad.folders = [];
  const broken = JSON.stringify({ architecture: bad });
  const stub = stubDeepSeek([broken, broken]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await assert.rejects(
        () => generateArchitecture({ idea: '想法', summary: fixtureSummary(), framework: fixtureFramework() }),
        (err) => err instanceof AiError && err.status === 422 &&
          err.detail.errors.some((e) => /architecture.layers/.test(e)) &&
          err.detail.errors.some((e) => /architecture.folders/.test(e))
      );
    });
    assert.equal(stub.calls.length, 2);
  } finally {
    stub.restore();
  }
});

test('refineArchitecture：在现有架构上精修，prompt 带上现有架构，保留原有目录', async () => {
  const refined = fixtureArchitecture().architecture;
  refined.folders.push({ path: 'src/integrations/wechat', purpose: '微信支付与登录集成' });
  refined.layers.push({ name: '集成层', responsibility: '对接微信登录与支付', folders: ['src/integrations'] });
  const stub = stubDeepSeek([JSON.stringify({ architecture: refined })]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await refineArchitecture({
        idea: '想法',
        summary: fixtureSummary(),
        framework: fixtureFramework(),
        architecture: fixtureArchitecture().architecture,
        instruction: '把微信集成单独拆一层',
      });
      assert.equal(result.architecture.layers.length, 4);
      assert.ok(result.architecture.folders.some((f) => f.path === 'src/app'), '应保留原有目录');
      assert.deepEqual(validateArchitecture({ architecture: result.architecture }).errors, []);
      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /现有架构/);
      assert.match(user, /src\/app/);
      assert.match(user, /把微信集成单独拆一层/);
    });
  } finally {
    stub.restore();
  }
});

test('adviseProgress：可选 github 会进 prompt 并影响建议；不传 github 保持旧行为', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixtureAdvice()), JSON.stringify(fixtureAdvice())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const withGithub = await adviseProgress({
        idea: '想法',
        summary: fixtureSummary(),
        framework: fixtureFramework(),
        github: {
          repo: 'laozhou/linli-group-buy',
          commits: [{ message: 'feat: 微信登录', author: 'bob', date: '2026-12-04' }],
          pulls: [{ title: 'feat: 下单接口', state: 'open' }],
        },
      });
      assert.deepEqual(Object.keys(withGithub), ['advice']);
      const withUser = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(withUser, /代码活动/);
      assert.match(withUser, /laozhou\/linli-group-buy/);
      assert.match(withUser, /feat: 微信登录/);
      assert.match(withUser, /feat: 下单接口/);

      await adviseProgress({ idea: '想法', summary: fixtureSummary(), framework: fixtureFramework() });
      const oldUser = stub.messages(1).find((m) => m.role === 'user').content;
      assert.ok(!oldUser.includes('代码活动'), '旧签名（无 github）不应出现代码活动');
    });
  } finally {
    stub.restore();
  }
});

test('新输入守卫：缺 architecture / 非法 github 都是 400，不发请求', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; throw new Error('测试禁止网络'); };
  try {
    await assert.rejects(
      () => generateArchitecture({ idea: '想法', summary: fixtureSummary() }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_FRAMEWORK_REQUIRED'
    );
    await assert.rejects(
      () => refineArchitecture({ idea: '想法', summary: fixtureSummary(), framework: fixtureFramework() }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_ARCHITECTURE_REQUIRED'
    );
    await assert.rejects(
      () => adviseProgress({ idea: '想法', summary: fixtureSummary(), framework: fixtureFramework(), github: 'not-an-object' }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_GITHUB_INVALID'
    );
    await assert.rejects(
      () => validateIdea({ idea: '   ' }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_IDEA_REQUIRED'
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ────────────── 导入仓库：结构分析 ──────────────

function fixtureRepoTree() {
  return [
    { path: 'README.md', type: 'blob' },
    { path: 'package.json', type: 'blob' },
    { path: 'src', type: 'tree' },
    { path: 'src/app', type: 'tree' },
    { path: 'src/app/main.js', type: 'blob' },
    { path: 'src/modules', type: 'tree' },
    { path: 'src/modules/order', type: 'tree' },
    { path: 'src/modules/order/order.js', type: 'blob' },
    { path: 'src/modules/user', type: 'tree' },
    { path: 'src/modules/user/user.js', type: 'blob' },
    { path: 'src/lib', type: 'tree' },
    { path: 'src/lib/http.js', type: 'blob' },
    { path: 'test', type: 'tree' },
    { path: 'test/order.test.js', type: 'blob' },
    { path: 'docs', type: 'tree' },
    { path: 'docs/design.md', type: 'blob' },
  ];
}

function fixtureRepoAnalysis() {
  return {
    analysis: {
      summary: '这是一个邻里团购小程序的 JavaScript 项目，按业务模块分目录，入口在 src/app。',
      modules: [
        { name: '订单模块', responsibility: '下单、支付与订单状态流转', outOfScope: ['退款分账'], folders: ['src/modules/order'] },
        { name: '用户与登录', responsibility: '微信登录与用户会话', outOfScope: ['企业账号'], folders: ['src/modules/user'] },
        { name: '入口与页面', responsibility: '小程序入口、路由与页面', outOfScope: ['运营后台'], folders: ['src/app'] },
      ],
      tech: [
        { name: '微信小程序', why: '用户都在微信里，无需另装 App' },
        { name: 'Node.js', why: '提供接口与本地开发工具' },
      ],
      layers: [
        { name: '入口层', responsibility: '接收请求与页面路由', folders: ['src/app'] },
        { name: '业务层', responsibility: '订单与用户业务规则', folders: ['src/modules'] },
        { name: '基础设施层', responsibility: 'HTTP 与工具函数', folders: ['src/lib'] },
      ],
      folders: [
        { path: 'src', purpose: '源码根目录' },
        { path: 'src/app', purpose: '入口与页面' },
        { path: 'src/modules', purpose: '业务模块' },
        { path: 'src/modules/order', purpose: '订单业务' },
        { path: 'src/lib', purpose: '公共工具' },
        { path: 'test', purpose: '测试代码' },
      ],
      decisions: [
        { question: '为什么按业务模块分目录？', choice: 'src/modules/<模块>', why: '业务边界清晰，方便分工' },
        { question: '为什么入口单独一层？', choice: 'src/app', why: '页面与业务解耦，便于替换端' },
      ],
    },
  };
}

test('validateRepositoryAnalysis：合法分析通过；数量/字段/重复/不存在路径都能被拒', () => {
  const treePaths = fixtureRepoTree().map((item) => item.path);
  const ok = validateRepositoryAnalysis(fixtureRepoAnalysis(), { treePaths });
  assert.deepEqual(ok.errors, []);

  const bad = clone(fixtureRepoAnalysis().analysis);
  bad.summary = '  ';
  bad.modules = bad.modules.slice(0, 2);
  bad.modules[0].name = '';
  bad.modules[1].responsibility = '';
  bad.tech = [];
  bad.layers = bad.layers.slice(0, 1);
  bad.folders = [
    { path: 'src', purpose: '源码根目录' },
    { path: 'src', purpose: '重复路径' },
    { path: 'not-exist-dir', purpose: '编造目录' },
  ];
  bad.decisions = bad.decisions.slice(0, 1);
  bad.decisions[0].why = '';

  const r = validateRepositoryAnalysis({ analysis: bad }, { treePaths });
  const joined = r.errors.join(' | ');
  assert.match(joined, /summary/);
  assert.match(joined, /modules: 数量/);
  assert.match(joined, /name/);
  assert.match(joined, /responsibility/);
  assert.match(joined, /tech: 数量/);
  assert.match(joined, /layers: 数量/);
  assert.match(joined, /folders: 数量/);
  assert.match(joined, /path: 重复/);
  assert.match(joined, /不在仓库 tree 中/);
  assert.match(joined, /decisions: 数量/);
});

test('analyzeRepository：合法输出返回 {analysis}，prompt 带上 repo/tree/README/已有模块', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixtureRepoAnalysis())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await analyzeRepository({
        repo: 'laozhou/linli-group-buy',
        tree: fixtureRepoTree(),
        readme: '邻里团购小程序：团长开团，邻居下单到店自提。',
        languages: { JavaScript: 12000, CSS: 800 },
        existing: {
          modules: [{ name: '订单模块' }, { name: '用户与登录' }],
          interfaces: [{ name: '创建订单' }],
          tasks: [{ title: '实现下单接口' }],
        },
      });
      assert.deepEqual(Object.keys(result), ['analysis']);
      assert.equal(result.analysis.modules.length, 3);
      assert.equal(result.analysis.folders.length, 6);
      assert.ok(result.analysis.modules.some((m) => m.name === '订单模块'), '应保留已有同义模块名');

      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /laozhou\/linli-group-buy/);
      assert.match(user, /\[D\] src\/modules\/order/);
      assert.match(user, /邻里团购小程序/);
      assert.match(user, /已有模块：订单模块/);
      assert.match(user, /JavaScript: 12000/);
    });
  } finally {
    stub.restore();
  }
});

test('analyzeRepository：首次输出路径不存在 → 带错误重试一次', async () => {
  const broken = clone(fixtureRepoAnalysis().analysis);
  broken.folders[0].path = 'src/not-in-tree';
  const stub = stubDeepSeek([JSON.stringify({ analysis: broken }), JSON.stringify(fixtureRepoAnalysis())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await analyzeRepository({ repo: 'a/b', tree: fixtureRepoTree(), readme: '', languages: {} });
      assert.equal(stub.calls.length, 2, '路径不存在应触发一次修复重试');
      assert.equal(result.analysis.folders.length, 6);
      const retryUser = stub.messages(1).slice(-1)[0].content;
      assert.match(retryUser, /不在仓库 tree 中/);
    });
  } finally {
    stub.restore();
  }
});

test('analyzeRepository：两次输出都不合法 → AiError(422)，detail 带具体错误', async () => {
  const broken = clone(fixtureRepoAnalysis().analysis);
  broken.modules = broken.modules.slice(0, 2);
  broken.folders = broken.folders.slice(0, 3);
  const payload = JSON.stringify({ analysis: broken });
  const stub = stubDeepSeek([payload, payload]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await assert.rejects(
        () => analyzeRepository({ repo: 'a/b', tree: fixtureRepoTree(), readme: '', languages: {} }),
        (err) => {
          assert.ok(err instanceof AiError);
          assert.equal(err.status, 422);
          assert.equal(err.code, 'AI_VALIDATION');
          assert.equal(err.detail.attempts, 2);
          assert.ok(err.detail.errors.some((e) => /modules: 数量/.test(e)));
          assert.ok(err.detail.errors.some((e) => /folders: 数量/.test(e)));
          return true;
        }
      );
    });
    assert.equal(stub.calls.length, 2);
  } finally {
    stub.restore();
  }
});

test('analyzeRepository：缺少 tree（空数组）时 400 AI_REPO_TREE_REQUIRED，不发请求', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; throw new Error('测试禁止网络'); };
  try {
    await assert.rejects(
      () => analyzeRepository({ repo: 'a/b', tree: [], readme: '' }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_REPO_TREE_REQUIRED'
    );
    await assert.rejects(
      () => analyzeRepository({ repo: 'a/b' }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_REPO_TREE_REQUIRED'
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('validateRepositoryAnalysis：path 允许带尾部斜杠，但会归一到 tree 路径', () => {
  const treePaths = fixtureRepoTree().map((item) => item.path);
  const analysis = fixtureRepoAnalysis();
  analysis.analysis.folders[1].path = 'src/app/';
  const r = validateRepositoryAnalysis(analysis, { treePaths });
  assert.deepEqual(r.errors, []);
  assert.equal(r.node.folders[1].path, 'src/app');
});

// ────────────── 初版代码框架 / 代码审核 ──────────────

function fixtureScaffold() {
  return {
    scaffold: {
      files: [
        { path: 'package.json', content: '{"name":"linli","type":"module","scripts":{"test":"node --test"}}' },
        { path: 'src/index.js', content: 'export function health() { return { ok: true }; }\n' },
        { path: 'src/routes/orders.js', content: 'export function createOrder() { throw new Error("Not implemented"); }\n' },
        { path: 'src/models/order.js', content: 'export const Order = { id: "string", status: "string", required: ["id"] };\n' },
        { path: 'test/health.test.js', content: 'import test from "node:test";\nimport assert from "node:assert/strict";\nimport { health } from "../src/index.js";\ntest("health", () => { assert.equal(health().ok, true); });\n' },
      ],
      testCommand: 'npm test',
      notes: 'Node.js 原生测试的初版框架；下一步补订单与支付模块的业务实现。',
    },
  };
}

function fixtureReview() {
  return {
    review: {
      verdict: 'needs_work',
      summary: '订单接口缺少库存校验，支付回调幂等未覆盖，建议返修后再合并。',
      findings: [
        {
          severity: 'major',
          module: '订单模块',
          file: 'src/routes/orders.js',
          line: 42,
          problem: '创建订单时没有校验库存',
          why: '并发下会超卖，邻居付了钱却拿不到货',
          suggestion: '在下单事务里做乐观锁扣减，库存不足返回 409',
        },
        {
          severity: 'minor',
          module: '支付与核销',
          file: 'src/routes/pay.js',
          problem: '支付回调没有幂等处理',
          why: '重复通知会重复改订单状态',
          suggestion: '用 transactionId 唯一索引兜底，重复回调直接返回 200',
        },
      ],
    },
  };
}

test('validateScaffold：合法脚手架通过；路径/数量/密钥/测试文件/总大小违规都能被拒', () => {
  const ok = validateScaffold(fixtureScaffold());
  assert.deepEqual(ok.errors, []);

  const bad = clone(fixtureScaffold().scaffold);
  bad.files = [
    { path: '../secret.env', content: 'x' },
    { path: '/abs/file.js', content: 'x' },
    { path: 'node_modules/pkg/index.js', content: 'x' },
    { path: 'dist/bundle.js', content: 'x' },
    { path: 'src/app.js', content: 'const key = "sk-abcdefghijklmnop";' },
  ];
  bad.testCommand = '';
  bad.notes = '';
  const r = validateScaffold(bad);
  const joined = r.errors.join(' | ');
  assert.match(joined, /path: 不能包含空段 \/ \. \/ \./);
  assert.match(joined, /不能是绝对路径/);
  assert.match(joined, /不能包含 node_modules/);
  assert.match(joined, /不能包含 node_modules/);
  assert.match(joined, /密钥样式/);
  assert.match(joined, /至少需要 1 个 test\/spec/);
  assert.match(joined, /testCommand/);
  assert.match(joined, /notes/);
});

test('validateScaffold：files 不足 5 个 / 总大小超限 被拒', () => {
  const few = clone(fixtureScaffold().scaffold);
  few.files = few.files.slice(0, 4);
  const r1 = validateScaffold(few);
  assert.ok(r1.errors.some((e) => /scaffold\.files: 数量/.test(e)));

  const big = clone(fixtureScaffold().scaffold);
  big.files[0].content = 'x'.repeat(SCAFFOLD_LIMITS.maxTotalChars + 1);
  const r2 = validateScaffold(big);
  assert.ok(r2.errors.some((e) => /总大小/.test(e)));
});

test('generateScaffold：合法输出返回 {scaffold}，prompt 带上技术栈/接口/架构目录', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixtureScaffold())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await generateScaffold({
        idea: '做一个邻里团购小程序',
        summary: fixtureSummary(),
        framework: fixtureFramework(),
        architecture: fixtureArchitecture().architecture,
      });
      assert.deepEqual(Object.keys(result), ['scaffold']);
      assert.equal(result.scaffold.files.length, 5);
      assert.equal(result.scaffold.testCommand, 'npm test');
      assert.ok(result.scaffold.files.some((f) => /test\.js$/.test(f.path)));

      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /Node\.js/);
      assert.match(user, /\/api\/groups/);
      assert.match(user, /src\/modules\/order/);
    });
  } finally {
    stub.restore();
  }
});

test('generateScaffold：首次输出不合法 → 带错误重试一次；两次不合法 → 422', async () => {
  const broken = clone(fixtureScaffold().scaffold);
  broken.files = broken.files.slice(0, 3);
  const stub = stubDeepSeek([JSON.stringify({ scaffold: broken }), JSON.stringify(fixtureScaffold())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await generateScaffold({
        idea: '想法',
        summary: fixtureSummary(),
        framework: fixtureFramework(),
        architecture: fixtureArchitecture().architecture,
      });
      assert.equal(stub.calls.length, 2);
      assert.equal(result.scaffold.files.length, 5);
      assert.match(stub.messages(1).slice(-1)[0].content, /没有通过校验/);
    });
  } finally {
    stub.restore();
  }

  const badStub = stubDeepSeek([JSON.stringify({ scaffold: broken }), JSON.stringify({ scaffold: broken })]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await assert.rejects(
        () => generateScaffold({ idea: '想法', summary: fixtureSummary(), framework: fixtureFramework(), architecture: fixtureArchitecture().architecture }),
        (err) => err instanceof AiError && err.status === 422 && err.code === 'AI_VALIDATION' &&
          err.detail.errors.some((e) => /scaffold\.files: 数量/.test(e))
      );
    });
    assert.equal(badStub.calls.length, 2);
  } finally {
    badStub.restore();
  }
});

test('validateReview：合法 review 通过；verdict/severity/file/字段缺失/pass 冲突都能被拒', () => {
  const ok = validateReview(fixtureReview());
  assert.deepEqual(ok.errors, []);

  const bad = clone(fixtureReview().review);
  bad.verdict = 'maybe';
  bad.summary = '  ';
  bad.findings = [
    { severity: 'critical', file: '', problem: '', why: '', suggestion: '' },
    { severity: 'major', file: 'src/x.js', problem: '问题', why: '后果', suggestion: '建议' },
  ];
  const r = validateReview({ review: bad });
  const joined = r.errors.join(' | ');
  assert.match(joined, /verdict/);
  assert.match(joined, /summary/);
  assert.match(joined, /severity/);
  assert.match(joined, /file/);
  assert.match(joined, /problem/);
  assert.match(joined, /why/);
  assert.match(joined, /suggestion/);

  const conflict = clone(fixtureReview().review);
  conflict.verdict = 'pass';
  const r2 = validateReview({ review: conflict });
  assert.ok(r2.errors.some((e) => /不能给 pass/.test(e)));
});

test('validateReview：findings 超过 20 条会被截断而不是报错', () => {
  const many = fixtureReview().review;
  many.findings = Array.from({ length: 25 }, (_, i) => ({
    severity: 'info',
    file: 'src/f' + i + '.js',
    problem: '问题 ' + i,
    why: '后果',
    suggestion: '建议',
  }));
  const r = validateReview({ review: many });
  assert.deepEqual(r.errors, []);
  assert.equal(r.node.findings.length, 20);
});

test('reviewCode：合法输出返回 {review}，prompt 带上 diff 与模块业务域', async () => {
  const diff = 'diff --git a/src/routes/orders.js b/src/routes/orders.js\n+ export function createOrder() { /* TODO */ }';
  const stub = stubDeepSeek([JSON.stringify(fixtureReview())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await reviewCode({
        repo: 'laozhou/linli-group-buy',
        branch: 'feat/orders',
        base: 'main',
        diff,
        framework: fixtureFramework(),
        architecture: fixtureArchitecture().architecture,
      });
      assert.deepEqual(Object.keys(result), ['review']);
      assert.equal(result.review.verdict, 'needs_work');
      assert.equal(result.review.findings.length, 2);

      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /feat\/orders/);
      assert.match(user, /diff --git/);
      assert.match(user, /订单模块/);
      const system = stub.messages(0).find((m) => m.role === 'system').content;
      assert.match(system, /不要输出补丁/);
    });
  } finally {
    stub.restore();
  }
});

test('reviewCode：首次不合法 → 重试一次；两次不合法 → 422', async () => {
  const broken = { review: { verdict: 'maybe', summary: '', findings: [] } };
  const stub = stubDeepSeek([JSON.stringify(broken), JSON.stringify(fixtureReview())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await reviewCode({ diff: 'diff --git a/x b/x', framework: fixtureFramework() });
      assert.equal(stub.calls.length, 2);
      assert.equal(result.review.verdict, 'needs_work');
    });
  } finally {
    stub.restore();
  }

  const badStub = stubDeepSeek([JSON.stringify(broken), JSON.stringify(broken)]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await assert.rejects(
        () => reviewCode({ diff: 'diff --git a/x b/x', framework: fixtureFramework() }),
        (err) => err instanceof AiError && err.status === 422 && err.code === 'AI_VALIDATION' &&
          err.detail.errors.some((e) => /verdict/.test(e))
      );
    });
    assert.equal(badStub.calls.length, 2);
  } finally {
    badStub.restore();
  }
});

test('新函数守卫：缺 architecture / 空 diff 都是 400，不发请求', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; throw new Error('测试禁止网络'); };
  try {
    await assert.rejects(
      () => generateScaffold({ idea: '想法', summary: fixtureSummary(), framework: fixtureFramework() }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_ARCHITECTURE_REQUIRED'
    );
    await assert.rejects(
      () => reviewCode({ diff: '   ', framework: fixtureFramework() }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_DIFF_REQUIRED'
    );
    await assert.rejects(
      () => reviewCode({ diff: 'diff --git a/x b/x' }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_FRAMEWORK_REQUIRED'
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

// ────────────── 任务分配 / 任务规划 ──────────────

function fixtureModules() {
  return [
    { id: 'M1', name: '订单模块', responsibility: '下单与订单状态', aiRole: '后端实现', reviewChecklist: ['库存校验', '支付回调幂等'] },
    { id: 'M2', name: '用户与登录', responsibility: '登录与会话', aiRole: '后端实现', reviewChecklist: ['鉴权与过期处理'] },
    { id: 'M3', name: '入口与页面', responsibility: '页面与路由', aiRole: '前端实现', reviewChecklist: ['空态与错误提示'] },
  ];
}

function fixtureTeam() {
  return {
    members: [
      { name: '阿周', role: '后端', modules: ['订单模块', '用户与登录'] },
      { name: '小林', role: '前端', modules: ['入口与页面'] },
      { name: '阿蓝', role: '全栈', modules: ['订单模块'] },
    ],
  };
}

// ────────────── 场景说明建议 / 模块审核清单建议 ──────────────

function fixtureScenarioSuggestions() {
  return {
    scenarios: [
      { title: '邻居成功下单并支付', description: '邻居在团购页选好数量下单并完成支付，订单进入待自提状态。', module: '订单模块', priority: 'P0' },
      { title: '库存不足时下单失败', description: '邻居点下单时库存刚被买完，页面提示已售罄并刷新剩余数量。', module: '订单模块', priority: 'P1' },
      { title: '未登录用户点下单', description: '没登录的邻居点下单会被引导去登录，登录成功后回到原来的团购页。', module: '用户与登录', priority: 'P1' },
      { title: '团长取消团购后的通知', description: '团长取消团购时，已付款的邻居收到说明，订单进入待处理状态。', module: '订单模块', priority: 'P0' },
      { title: '首页没有团购时的空态', description: '附近没有进行中的团购时，首页显示空态引导，而不是报错或白屏。', module: '入口与页面', priority: 'P1' },
    ],
  };
}

function fixtureChecklistSuggestions() {
  return {
    modules: [
      { name: '订单模块', reviewChecklist: ['库存不足会明确报错', '并发下单不会超卖', '支付回调重复通知不重复改单'] },
      { name: '用户与登录', reviewChecklist: ['未登录访问会引导登录', '登录态过期会静默续期', '手机号授权被拒有兜底'] },
      { name: '入口与页面', reviewChecklist: ['空数据有引导', '售罄与截单文案不同', '网络失败可以重试'] },
    ],
  };
}

function fixtureRepoAnalysisWithChecklists() {
  const fixture = fixtureRepoAnalysis();
  for (const module of fixture.analysis.modules) {
    module.reviewChecklist = [
      '关键输入有校验，非法输入会明确报错',
      '失败路径有兜底，不会静默丢数据',
      '对外接口的错误码与契约一致',
    ];
  }
  return fixture;
}

test('validateScenarioSuggestions：合法通过；数量/未知模块/priority/空字段/重复 title 都能被拒', () => {
  const modules = fixtureModules();
  const ok = validateScenarioSuggestions(fixtureScenarioSuggestions(), { modules, existing: [] });
  assert.deepEqual(ok.errors, []);

  const bad = clone(fixtureScenarioSuggestions().scenarios);
  bad[0].title = '';
  bad[1].description = '';
  bad[1].priority = 'P2';
  bad[2].module = '不存在的模块';
  bad[3].title = '库存不足时下单失败';
  bad[4].title = '历史已经有的场景';
  const r = validateScenarioSuggestions({ scenarios: bad }, { modules, existing: [{ title: '历史已经有的场景' }] });
  const joined = r.errors.join(' | ');
  assert.match(joined, /title: 不能为空/);
  assert.match(joined, /description/);
  assert.match(joined, /priority/);
  assert.match(joined, /未知模块/);
  assert.match(joined, /title: 重复（库存不足时下单失败）/);
  assert.match(joined, /与已有场景重复/);

  const few = validateScenarioSuggestions({ scenarios: bad.slice(0, 4) }, { modules, existing: [] });
  assert.ok(few.errors.some((e) => /scenarios: 数量/.test(e)));
});

test('suggestScenarios：合法输出返回 {scenarios}，prompt 带上画像/模块/已有场景', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixtureScenarioSuggestions())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await suggestScenarios({
        idea: '做一个邻里团购小程序',
        summary: fixtureSummary(),
        modules: fixtureModules(),
        existing: [{ title: '历史已经有的场景' }],
      });
      assert.deepEqual(Object.keys(result), ['scenarios']);
      assert.equal(result.scenarios.length, 5);
      assert.equal(result.scenarios[0].priority, 'P0');

      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /需求画像/);
      assert.match(user, /订单模块/);
      assert.match(user, /历史已经有的场景/);
    });
  } finally {
    stub.restore();
  }
});

test('suggestScenarios：缺 modules 400，不发请求；首次 priority 非法→重试，两次非法→422', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; throw new Error('测试禁止网络'); };
  try {
    await assert.rejects(
      () => suggestScenarios({ idea: '想法', summary: fixtureSummary(), modules: [] }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_MODULES_REQUIRED'
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }

  const broken = clone(fixtureScenarioSuggestions());
  broken.scenarios[0].priority = 'P2';
  const stub = stubDeepSeek([JSON.stringify(broken), JSON.stringify(fixtureScenarioSuggestions())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await suggestScenarios({ idea: '想法', summary: fixtureSummary(), modules: fixtureModules() });
      assert.equal(stub.calls.length, 2);
      assert.equal(result.scenarios.length, 5);
      assert.match(stub.messages(1).slice(-1)[0].content, /priority/);
    });
  } finally {
    stub.restore();
  }

  const badStub = stubDeepSeek([JSON.stringify(broken), JSON.stringify(broken)]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await assert.rejects(
        () => suggestScenarios({ idea: '想法', summary: fixtureSummary(), modules: fixtureModules() }),
        (err) => err instanceof AiError && err.status === 422 && err.detail.errors.some((e) => /priority/.test(e))
      );
    });
    assert.equal(badStub.calls.length, 2);
  } finally {
    badStub.restore();
  }
});

test('validateChecklistSuggestions：合法通过；缺模块/未知模块/条数/重复清单项都能被拒', () => {
  const modules = fixtureModules();
  const ok = validateChecklistSuggestions(fixtureChecklistSuggestions(), { modules });
  assert.deepEqual(ok.errors, []);

  const bad = clone(fixtureChecklistSuggestions().modules);
  bad[0].reviewChecklist = bad[0].reviewChecklist.slice(0, 2);
  bad[1].reviewChecklist = ['重复项', '重复项', '另一个项'];
  bad.splice(2);
  const r = validateChecklistSuggestions({ modules: bad }, { modules });
  const joined = r.errors.join(' | ');
  assert.match(joined, /reviewChecklist: 数量/);
  assert.match(joined, /重复（重复项）/);
  assert.match(joined, /没有生成审核清单：入口与页面/);

  const unknown = clone(fixtureChecklistSuggestions().modules);
  unknown.push({ name: '未知模块', reviewChecklist: ['a', 'b', 'c'] });
  const r2 = validateChecklistSuggestions({ modules: unknown }, { modules });
  assert.ok(r2.errors.some((e) => /不在输入模块列表中/.test(e)));
});

test('suggestChecklists：合法输出返回 {modules}，prompt 带上模块职责与角色', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixtureChecklistSuggestions())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await suggestChecklists({ modules: fixtureModules() });
      assert.deepEqual(Object.keys(result), ['modules']);
      assert.equal(result.modules.length, 3);
      assert.ok(result.modules.every((m) => m.reviewChecklist.length >= 3));

      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /订单模块/);
      assert.match(user, /后端实现/);
      assert.match(user, /下单与订单状态/);
    });
  } finally {
    stub.restore();
  }
});

test('suggestChecklists：缺 modules 400；首次缺模块→重试，两次非法→422', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; throw new Error('测试禁止网络'); };
  try {
    await assert.rejects(
      () => suggestChecklists({ modules: [] }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_MODULES_REQUIRED'
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }

  const broken = clone(fixtureChecklistSuggestions());
  broken.modules = broken.modules.slice(0, 2);
  const stub = stubDeepSeek([JSON.stringify(broken), JSON.stringify(fixtureChecklistSuggestions())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await suggestChecklists({ modules: fixtureModules() });
      assert.equal(stub.calls.length, 2);
      assert.equal(result.modules.length, 3);
      assert.match(stub.messages(1).slice(-1)[0].content, /没有生成审核清单/);
    });
  } finally {
    stub.restore();
  }

  const badStub = stubDeepSeek([JSON.stringify(broken), JSON.stringify(broken)]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await assert.rejects(
        () => suggestChecklists({ modules: fixtureModules() }),
        (err) => err instanceof AiError && err.status === 422 && err.detail.errors.some((e) => /没有生成审核清单/.test(e))
      );
    });
    assert.equal(badStub.calls.length, 2);
  } finally {
    badStub.restore();
  }
});

test('analyzeRepository：模块可带 reviewChecklist（3~6 条），prompt 要求生成', async () => {
  const treePaths = fixtureRepoTree().map((item) => item.path);
  const ok = validateRepositoryAnalysis(fixtureRepoAnalysisWithChecklists(), { treePaths });
  assert.deepEqual(ok.errors, []);

  const bad = fixtureRepoAnalysisWithChecklists();
  bad.analysis.modules[0].reviewChecklist = ['只有一条'];
  bad.analysis.modules[1].reviewChecklist = ['重复项', '重复项', '另一条'];
  const r = validateRepositoryAnalysis(bad, { treePaths });
  const joined = r.errors.join(' | ');
  assert.match(joined, /reviewChecklist: 数量/);
  assert.match(joined, /reviewChecklist\[1\]: 重复/);

  const stub = stubDeepSeek([JSON.stringify(fixtureRepoAnalysisWithChecklists())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await analyzeRepository({ repo: 'a/b', tree: fixtureRepoTree(), readme: '', languages: {} });
      assert.equal(result.analysis.modules[0].reviewChecklist.length, 3);
      const system = stub.messages(0).find((m) => m.role === 'system').content;
      assert.match(system, /reviewChecklist/);
    });
  } finally {
    stub.restore();
  }
});

test('suggestScenarios/suggestChecklists 与校验器都从 v2 模块导出可用', () => {
  for (const fn of [suggestScenarios, suggestChecklists, validateScenarioSuggestions, validateChecklistSuggestions]) {
    assert.equal(typeof fn, 'function');
  }
});

function fixtureAssignTasksInput() {
  return {
    modules: fixtureModules(),
    team: fixtureTeam(),
    tasks: [
      { id: 'T1', title: '实现创建订单', module: '订单模块', assignee: '', status: 'todo', branch: 'feat/order-create' },
      { id: 'T2', title: '实现微信登录', module: '用户与登录', assignee: '', status: 'todo', branch: 'feat/user-login' },
      { id: 'T3', title: '做首页空态', module: '入口与页面', assignee: '', status: 'todo', branch: 'feat/home-empty' },
    ],
  };
}

function fixtureAssignments() {
  return {
    assignments: [
      { taskId: 'T1', assignee: '阿周', reason: '订单模块负责人，当前任务数最少' },
      { taskId: 'T2', assignee: '阿周', reason: '用户与登录在后端职责内' },
      { taskId: 'T3', assignee: '小林', reason: '前端页面由他负责' },
    ],
  };
}

function fixturePlannedTasks() {
  return {
    tasks: [
      { id: 'T1', title: '实现创建订单接口', module: '订单模块', assignee: '阿周', estimate: 5, branch: 'feat/order-create', note: '先做库存校验再做支付' },
      { id: 'T2', title: '实现微信登录', module: '用户与登录', assignee: '阿周', estimate: 3, branch: 'feat/user-login', note: '' },
      { id: 'T3', title: '做首页空态', module: '入口与页面', assignee: '小林', estimate: 2, branch: 'feat/home-empty', note: '需要设计稿' },
    ],
  };
}

test('validateAssignments：合法通过；未知/重复 taskId、非成员、缺 reason、漏任务都能被拒', () => {
  const taskIds = ['T1', 'T2', 'T3'];
  const memberNames = fixtureTeam().members.map((m) => m.name);
  const ok = validateAssignments(fixtureAssignments(), { taskIds, memberNames });
  assert.deepEqual(ok.errors, []);

  const bad = {
    assignments: [
      { taskId: 'T1', assignee: '阿周', reason: '' },
      { taskId: 'T1', assignee: '不存在的人', reason: '理由' },
      { taskId: 'T99', assignee: '小林', reason: '理由' },
    ],
  };
  const r = validateAssignments(bad, { taskIds, memberNames });
  const joined = r.errors.join(' | ');
  assert.match(joined, /reason/);
  assert.match(joined, /重复（T1）/);
  assert.match(joined, /不存在的任务 T99/);
  assert.match(joined, /不是团队成员/);
  assert.match(joined, /没有分配负责人：T2, T3/);
});

test('assignTasks：合法输出返回 {assignments}，prompt 带上模块清单/团队/任务', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixtureAssignments())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const input = fixtureAssignTasksInput();
      const result = await assignTasks(input);
      assert.deepEqual(Object.keys(result), ['assignments']);
      assert.equal(result.assignments.length, 3);
      assert.equal(result.assignments[0].assignee, '阿周');

      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /订单模块/);
      assert.match(user, /库存校验/);
      assert.match(user, /阿周/);
      assert.match(user, /T1/);
    });
  } finally {
    stub.restore();
  }
});

test('assignTasks：缺任务/缺成员 400，不发请求', async () => {
  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; throw new Error('测试禁止网络'); };
  try {
    await assert.rejects(
      () => assignTasks({ modules: fixtureModules(), team: fixtureTeam(), tasks: [] }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_TASKS_REQUIRED'
    );
    await assert.rejects(
      () => assignTasks({ modules: fixtureModules(), team: { members: [] }, tasks: fixtureAssignTasksInput().tasks }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_TEAM_REQUIRED'
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('assignTasks：首次非团队/漏任务 → 重试一次；两次不合法 → 422', async () => {
  const broken = clone(fixtureAssignments());
  broken.assignments[0].assignee = '编造的人';
  const stub = stubDeepSeek([JSON.stringify(broken), JSON.stringify(fixtureAssignments())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await assignTasks(fixtureAssignTasksInput());
      assert.equal(stub.calls.length, 2);
      assert.equal(result.assignments.length, 3);
      assert.match(stub.messages(1).slice(-1)[0].content, /不是团队成员/);
    });
  } finally {
    stub.restore();
  }

  const badStub = stubDeepSeek([JSON.stringify(broken), JSON.stringify(broken)]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await assert.rejects(
        () => assignTasks(fixtureAssignTasksInput()),
        (err) => err instanceof AiError && err.status === 422 && err.code === 'AI_VALIDATION' &&
          err.detail.errors.some((e) => /不是团队成员/.test(e))
      );
    });
    assert.equal(badStub.calls.length, 2);
  } finally {
    badStub.restore();
  }
});

test('validatePlannedTasks：合法通过；数量/未知模块/非成员/estimate/branch/重复都能被拒', () => {
  const modules = fixtureModules();
  const memberNames = fixtureTeam().members.map((m) => m.name);
  const ok = validatePlannedTasks(fixturePlannedTasks(), { modules, memberNames });
  assert.deepEqual(ok.errors, []);

  const bad = clone(fixturePlannedTasks().tasks);
  bad[0].title = '';
  bad[1].module = '不存在的模块';
  bad[1].title = '实现创建订单接口';
  bad[1].assignee = '编造的人';
  bad[1].estimate = 4;
  bad[1].branch = 'Feat/User Login';
  bad[2].id = 'T1';
  bad[2].title = '实现创建订单接口';
  const r = validatePlannedTasks({ tasks: bad }, { modules, memberNames });
  const joined = r.errors.join(' | ');
  assert.match(joined, /title: 不能为空/);
  assert.match(joined, /未知模块/);
  assert.match(joined, /不是团队成员/);
  assert.match(joined, /estimate/);
  assert.match(joined, /branch/);
  assert.match(joined, /id: 重复（T1）/);
  assert.match(joined, /title: 重复任务/);

  const few = validatePlannedTasks({ tasks: bad.slice(0, 2) }, { modules, memberNames });
  assert.ok(few.errors.some((e) => /tasks: 数量/.test(e)));
});

test('planTasks：合法输出返回 {tasks}，prompt 带上现有任务与补充要求', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixturePlannedTasks())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await planTasks({
        modules: fixtureModules(),
        team: fixtureTeam(),
        existingTasks: [{ id: 'T1', title: '实现创建订单接口', module: '订单模块' }],
        instruction: '先做订单主流程',
      });
      assert.deepEqual(Object.keys(result), ['tasks']);
      assert.equal(result.tasks.length, 3);
      assert.equal(result.tasks[0].branch, 'feat/order-create');

      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /已有任务/);
      assert.match(user, /实现创建订单接口/);
      assert.match(user, /先做订单主流程/);
    });
  } finally {
    stub.restore();
  }
});

test('planTasks：个人项目可规划任务，缺少团队成员时负责人留空', async () => {
  const proposed = fixturePlannedTasks();
  const unassigned = { tasks: proposed.tasks.map((task) => ({ ...task, assignee: '' })) };
  const stub = stubDeepSeek([JSON.stringify(proposed), JSON.stringify(unassigned)]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await planTasks({ modules: fixtureModules() });
      assert.equal(result.tasks.length, unassigned.tasks.length);
      assert.ok(result.tasks.every((task) => task.assignee === ''));
    });
    assert.equal(stub.calls.length, 2);
  } finally {
    stub.restore();
  }
});

test('planTasks：首次分支非法 → 重试一次；两次不合法 → 422；缺 modules 400', async () => {
  const broken = clone(fixturePlannedTasks());
  broken.tasks[0].branch = 'Feat Order Create';
  const stub = stubDeepSeek([JSON.stringify(broken), JSON.stringify(fixturePlannedTasks())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await planTasks({ modules: fixtureModules(), team: fixtureTeam() });
      assert.equal(stub.calls.length, 2);
      assert.equal(result.tasks.length, 3);
      assert.match(stub.messages(1).slice(-1)[0].content, /branch/);
    });
  } finally {
    stub.restore();
  }

  const badStub = stubDeepSeek([JSON.stringify(broken), JSON.stringify(broken)]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await assert.rejects(
        () => planTasks({ modules: fixtureModules(), team: fixtureTeam() }),
        (err) => err instanceof AiError && err.status === 422 && err.detail.errors.some((e) => /branch/.test(e))
      );
    });
    assert.equal(badStub.calls.length, 2);
  } finally {
    badStub.restore();
  }

  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; throw new Error('测试禁止网络'); };
  try {
    await assert.rejects(
      () => planTasks({ modules: [], team: fixtureTeam() }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_MODULES_REQUIRED'
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('reviewCode：prompt 带上模块 aiRole 与 reviewChecklist（逐条核对）', async () => {
  const framework = { modules: fixtureModules() };
  const stub = stubDeepSeek([JSON.stringify(fixtureReview())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await reviewCode({
        repo: 'a/b',
        branch: 'feat/orders',
        base: 'main',
        diff: 'diff --git a/src/orders.js b/src/orders.js',
        framework,
        architecture: {},
      });
      const system = stub.messages(0).find((m) => m.role === 'system').content;
      assert.match(system, /aiRole/);
      assert.match(system, /reviewChecklist/);
      assert.match(system, /未满足/);

      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /模块审核清单/);
      assert.match(user, /库存校验/);
      assert.match(user, /支付回调幂等/);
      assert.match(user, /后端实现/);
    });
  } finally {
    stub.restore();
  }
});

test('assignTasks/planTasks/校验器都从 v2 模块导出可用', () => {
  assert.equal(typeof assignTasks, 'function');
  assert.equal(typeof planTasks, 'function');
  assert.equal(typeof validateAssignments, 'function');
  assert.equal(typeof validatePlannedTasks, 'function');
});

// ────────────── 技术约束 / 仓库场景反推 ──────────────

function fixtureRepoAnalysisWithScenarios() {
  const fixture = fixtureRepoAnalysis();
  fixture.analysis.scenarios = [
    { title: '邻居下单并支付', description: '邻居在团购页选好数量下单并完成支付，订单进入待自提状态。', module: '订单模块', priority: 'P0' },
    { title: '库存不足时下单失败', description: '邻居点下单时库存刚被买完，页面提示已售罄并刷新余量。', module: '订单模块', priority: 'P1' },
    { title: '未登录用户被引导登录', description: '没登录的邻居点下单会先被引导去登录，登录后回到团购页。', module: '用户与登录', priority: 'P1' },
    { title: '首页没有团购时的空态', description: '附近没有进行中团购时，首页显示空态引导而不是白屏。', module: '入口与页面', priority: 'P1' },
    { title: '只有团长能发起团购', description: '普通邻居看不到开团入口，避免越权创建团购。', module: '入口与页面', priority: 'P0' },
  ];
  return fixture;
}

test('generateFramework/refineFramework/generateScaffold：constraints 进入 prompt，缺省不出现', async () => {
  const stub = stubDeepSeek([
    JSON.stringify({ framework: fixtureFramework() }),
    JSON.stringify({ framework: fixtureFramework() }),
    JSON.stringify(fixtureScaffold()),
    JSON.stringify({ framework: fixtureFramework() }),
  ]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await generateFramework({ idea: '想法', summary: fixtureSummary(), constraints: '只能用 Node.js + SQLite，禁止云服务' });
      const frameworkUser = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(frameworkUser, /技术约束/);
      assert.match(frameworkUser, /只能用 Node\.js \+ SQLite/);

      await refineFramework({ idea: '想法', summary: fixtureSummary(), framework: fixtureFramework(), constraints: '前端必须用原生 JS' });
      const refineUser = stub.messages(1).find((m) => m.role === 'user').content;
      assert.match(refineUser, /技术约束/);
      assert.match(refineUser, /原生 JS/);

      await generateScaffold({
        idea: '想法',
        summary: fixtureSummary(),
        framework: fixtureFramework(),
        architecture: fixtureArchitecture().architecture,
        constraints: '数据库必须使用 PostgreSQL',
      });
      const scaffoldUser = stub.messages(2).find((m) => m.role === 'user').content;
      assert.match(scaffoldUser, /技术约束/);
      assert.match(scaffoldUser, /PostgreSQL/);

      await generateFramework({ idea: '想法', summary: fixtureSummary() });
      const plainUser = stub.messages(3).find((m) => m.role === 'user').content;
      assert.ok(!plainUser.includes('技术约束'), '缺省 constraints 不应引入约束段落');
    });
  } finally {
    stub.restore();
  }
});

test('analyzeRepository：可反推 scenarios（5~15），合法通过；旧输出无 scenarios 仍兼容', () => {
  const treePaths = fixtureRepoTree().map((item) => item.path);
  const withScenarios = fixtureRepoAnalysisWithScenarios();

  const ok = validateRepositoryAnalysis(withScenarios, { treePaths });
  assert.deepEqual(ok.errors, []);
  assert.equal(ok.node.scenarios.length, 5);

  const legacy = validateRepositoryAnalysis(fixtureRepoAnalysis(), { treePaths });
  assert.deepEqual(legacy.errors, []);
  assert.deepEqual(legacy.node.scenarios, []);

  const bad = clone(withScenarios);
  bad.analysis.scenarios = [
    { title: '', description: '', module: '未知模块', priority: 'P2' },
    { title: '重复标题', description: '描述', module: '订单模块', priority: 'P0' },
    { title: '重复标题', description: '描述', module: '订单模块', priority: 'P0' },
  ];
  const r = validateRepositoryAnalysis(bad, { treePaths });
  const joined = r.errors.join(' | ');
  assert.match(joined, /analysis\.scenarios: 数量/);
  assert.match(joined, /title: 不能为空/);
  assert.match(joined, /description/);
  assert.match(joined, /priority/);
  assert.match(joined, /未知模块/);
  assert.match(joined, /title: 重复（重复标题）/);
});

test('analyzeRepository：真实输出带 scenarios，prompt 要求从代码/README 反推', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixtureRepoAnalysisWithScenarios())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await analyzeRepository({ repo: 'a/b', tree: fixtureRepoTree(), readme: '', languages: {} });
      assert.equal(result.analysis.scenarios.length, 5);
      assert.ok(result.analysis.scenarios.every((s) => ['P0', 'P1'].includes(s.priority)));

      const system = stub.messages(0).find((m) => m.role === 'system').content;
      assert.match(system, /scenarios/);
      assert.match(system, /反推/);
      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /反推的场景说明/);
    });
  } finally {
    stub.restore();
  }
});

// ────────────── 多轮想法追问 / 想法验证支持 Q&A ──────────────

function fixtureIdeaQaRounds() {
  return [
    {
      round: 1,
      questions: [{ question: '这个产品给谁用？' }, { question: '他们现在怎么解决？' }],
      answers: [
        { question: '这个产品给谁用？', answer: '小区邻居和团长' },
        { question: '他们现在怎么解决？', answer: '微信群接龙加表格对账' },
      ],
    },
    {
      round: 2,
      questions: [{ question: '现在最痛的一步是什么？' }],
      answers: [{ question: '现在最痛的一步是什么？', answer: '团长对账和催付款' }],
    },
  ];
}

function fixtureAskIdeaQuestions() {
  return {
    questions: [
      { id: 'q1', question: '团长开一场团大概要花多少时间在接龙和对账上？', why: '判断这个痛点有多强烈' },
      { id: 'q2', question: '邻居现在会因为什么原因放弃下单？', why: '找到流失的关键环节' },
      { id: 'q3', question: '你希望上线后第一个月达到什么结果？', why: '定义成功的标准' },
    ],
  };
}

test('validateAskIdeaQuestions：合法通过；数量/空字段/id/重复旧问题都能被拒', () => {
  const previous = fixtureIdeaQaRounds();
  const ok = validateAskIdeaQuestions(fixtureAskIdeaQuestions(), { round: 1, previous });
  assert.deepEqual(ok.errors, []);

  const round5ok = validateAskIdeaQuestions({
    questions: [
      { id: 'q1', question: '最后一个问题：你愿意先找几位团长试用？', why: '确定验证范围' },
      { id: 'q2', question: '如果两周做不出来，你打算怎么取舍？', why: '确定优先级底线' },
    ],
  }, { round: 5, previous });
  assert.deepEqual(round5ok.errors, []);

  const bad = {
    questions: [
      { id: 'q1', question: '', why: '' },
      { id: 'q1', question: '这个产品给谁用？', why: '重复之前的问题' },
    ],
  };
  const r = validateAskIdeaQuestions(bad, { round: 1, previous });
  const joined = r.errors.join(' | ');
  assert.match(joined, /questions: 数量/);
  assert.match(joined, /question: 不能为空/);
  assert.match(joined, /why: 不能为空/);
  assert.match(joined, /id: 重复（q1）/);
  assert.match(joined, /不要重复之前轮次问过的问题/);

  const tooManyRound5 = validateAskIdeaQuestions({
    questions: [1, 2, 3, 4].map((n) => ({ id: 'q' + n, question: '收尾问题 ' + n, why: '理由' })),
  }, { round: 5, previous });
  assert.ok(tooManyRound5.errors.some((e) => /questions: 数量/.test(e)));
});

test('askIdea：合法输出返回 {questions}，多轮 prompt 带上之前的问答', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixtureAskIdeaQuestions())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await askIdea({ idea: '做一个邻里团购小程序', name: '邻里团购', round: 3, previous: fixtureIdeaQaRounds() });
      assert.deepEqual(Object.keys(result), ['questions']);
      assert.equal(result.questions.length, 3);
      assert.equal(result.questions[0].id, 'q1');

      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /第 3 轮/);
      assert.match(user, /这个产品给谁用？/);
      assert.match(user, /小区邻居和团长/);
      assert.match(user, /现在最痛的一步是什么？/);
    });
  } finally {
    stub.restore();
  }
});

test('askIdea：第 5 轮 prompt 要求收尾问题；缺 idea / round 非法 400 不发网', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixtureAskIdeaQuestions())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await askIdea({ idea: '想法', round: 5, previous: fixtureIdeaQaRounds() });
      const user = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(user, /最后一轮/);
      assert.match(user, /2~3 个收尾问题/);
    });
  } finally {
    stub.restore();
  }

  const realFetch = globalThis.fetch;
  let calls = 0;
  globalThis.fetch = () => { calls += 1; throw new Error('测试禁止网络'); };
  try {
    await assert.rejects(
      () => askIdea({ idea: '   ', round: 1 }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_IDEA_REQUIRED'
    );
    await assert.rejects(
      () => askIdea({ idea: '想法', round: 6 }),
      (err) => err instanceof AiError && err.status === 400 && err.code === 'AI_ROUND_INVALID'
    );
    assert.equal(calls, 0);
  } finally {
    globalThis.fetch = realFetch;
  }
});

test('askIdea：首次重复旧问题 → 重试一次；两次不合法 → 422', async () => {
  const broken = clone(fixtureAskIdeaQuestions());
  broken.questions[0].question = '这个产品给谁用？';
  const stub = stubDeepSeek([JSON.stringify(broken), JSON.stringify(fixtureAskIdeaQuestions())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const result = await askIdea({ idea: '想法', round: 2, previous: fixtureIdeaQaRounds() });
      assert.equal(stub.calls.length, 2);
      assert.equal(result.questions.length, 3);
      assert.match(stub.messages(1).slice(-1)[0].content, /不要重复之前轮次问过的问题/);
    });
  } finally {
    stub.restore();
  }

  const badStub = stubDeepSeek([JSON.stringify(broken), JSON.stringify(broken)]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      await assert.rejects(
        () => askIdea({ idea: '想法', round: 2, previous: fixtureIdeaQaRounds() }),
        (err) => err instanceof AiError && err.status === 422 && err.detail.errors.some((e) => /不要重复之前轮次问过的问题/.test(e))
      );
    });
    assert.equal(badStub.calls.length, 2);
  } finally {
    badStub.restore();
  }
});

test('validateIdea：传 qa 时 prompt 含问答证据，不传 qa 保持旧 prompt', async () => {
  const stub = stubDeepSeek([JSON.stringify(fixtureIdeaAnalysis()), JSON.stringify(fixtureIdeaAnalysis())]);
  try {
    await withEnv({ DEEPSEEK_API_KEY: 'deepseek-fixture-v2-key' }, async () => {
      const withQa = await validateIdea({ idea: '做一个邻里团购小程序', name: '邻里团购', qa: fixtureIdeaQaRounds() });
      assert.equal(withQa.analysis.verdict, 'caution');
      const withQaUser = stub.messages(0).find((m) => m.role === 'user').content;
      assert.match(withQaUser, /想法澄清问答/);
      assert.match(withQaUser, /小区邻居和团长/);
      assert.match(withQaUser, /最痛的一步/);
      assert.match(withQaUser, /团长对账和催付款/);
      const withQaSystem = stub.messages(0).find((m) => m.role === 'system').content;
      assert.match(withQaSystem, /必须把它当作证据/);

      await validateIdea({ idea: '做一个邻里团购小程序' });
      const plainUser = stub.messages(1).find((m) => m.role === 'user').content;
      assert.ok(!plainUser.includes('想法澄清问答'), '不传 qa 时不应出现问答证据段');
    });
  } finally {
    stub.restore();
  }
});

test('askIdea / validateAskIdeaQuestions 都从 v2 模块导出可用', () => {
  assert.equal(typeof askIdea, 'function');
  assert.equal(typeof validateAskIdeaQuestions, 'function');
});

