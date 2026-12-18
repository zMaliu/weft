// v4 工作台：澄清 → 框架 → 进度（不依赖 AI 的存储/API 测试）
import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

const dir = await mkdtemp(join(tmpdir(), 'loom-v2-'));
process.env.LOOM_V2_DATA_DIR = join(dir, 'projects');
process.env.LOOM_V2_IDEA_DIR = join(dir, 'ideas');

const store = await import('../src/v2/store.mjs');

test.after(async () => { await rm(dir, { recursive: true, force: true }); });

test('创建项目：默认停在澄清步骤，数据为空', async () => {
  const doc = await store.createProject({ idea: '做一个社区花店的预订与自提小程序', name: '花店预订' });
  assert.match(doc.project.id, /^p_[0-9a-f]{8}$/);
  assert.equal(doc.project.step, 'clarify');
  assert.equal(doc.clarify.status, 'asking');
  assert.equal(doc.framework.status, 'empty');
  const home = await store.listProjects();
  assert.equal(home.length, 1);
  assert.equal(home[0].name, '花店预订');
});

test('澄清：保存回答、生成摘要、确认后进入框架', async () => {
  const doc = await store.createProject({ idea: '做一个自由摄影师的档期与选片工具' });
  doc.clarify.questions = [
    { id: 'Q1', q: '主要给谁用？', why: '决定边界', options: ['摄影师', '客户'], answer: '' },
    { id: 'Q2', q: 'v0.1 要包含交付吗？', why: '决定范围', options: ['要', '不要'], answer: '' },
  ];
  await store.saveProject(doc);
  const answered = await store.saveAnswers(doc, [{ id: 'Q1', answer: '摄影师' }, { id: 'Q2', answer: '要' }]);
  assert.equal(answered.clarify.qa.length, 2);
  const summarized = await store.saveClarify(answered, {
    summary: { users: '自由摄影师', goal: '管档期与选片', inScope: ['档期', '选片'], outOfScope: ['修图'], constraints: ['单机'], success: ['一周内能约满'] },
    status: 'ready',
  });
  assert.equal(summarized.clarify.summary.users, '自由摄影师');
  const next = await store.setStep(summarized, 'framework');
  assert.equal(next.project.step, 'framework');
});

test('框架：保存时会补齐 ID、限制任务状态、修正非法引用', async () => {
  const doc = await store.createProject({ idea: '做一个团队周报填写与汇总工具' });
  const saved = await store.saveFramework(doc, {
    modules: [{ id: 'M1', name: '填写', responsibility: '成员填写', reviewChecklist: ['必填校验', '错误处理'] }, { name: '汇总' }],
    tech: [{ name: 'Node', why: '简单' }],
    interfaces: [{ name: '提交周报', module: '不存在', method: 'post', path: 'reports' }],
    tasks: [{ title: '写周报页', module: 'M2', status: 'weird', estimate: 99, branch: 'feat/weekly-form' }],
  });
  assert.equal(saved.framework.modules.length, 2);
  assert.equal(saved.framework.modules[1].id, 'M2');
  assert.equal(saved.framework.interfaces[0].method, 'POST');
  assert.equal(saved.framework.interfaces[0].path, '/reports');
  assert.equal(saved.framework.interfaces[0].module, 'M1');
  assert.equal(saved.framework.tasks[0].status, 'todo');
  assert.equal(saved.framework.tasks[0].estimate, 3);
  assert.deepEqual(saved.framework.modules[0].reviewChecklist, ['必填校验', '错误处理']);
  assert.equal(saved.framework.tasks[0].branch, 'feat/weekly-form');
  assert.equal(saved.framework.status, 'draft');
});

test('进度：更新任务状态与阻塞，统计只保留三个数字', async () => {
  const doc = await store.createProject({ idea: '做一个团队周报填写与汇总工具' });
  let current = await store.saveFramework(doc, {
    modules: [{ id: 'M1', name: '填写', responsibility: '' }],
    tasks: [
      { id: 'T1', title: '周报表单', module: 'M1', status: 'todo' },
      { id: 'T2', title: '汇总页', module: 'M1', status: 'doing' },
      { id: 'T3', title: '提醒', module: 'M1', status: 'blocked', blocker: '等消息通道', assignee: '小林' },
    ],
  });
  const next = await store.saveTasks(current, [
    { ...current.framework.tasks[0], status: 'done' },
    current.framework.tasks[1],
    current.framework.tasks[2],
  ]);
  const payload = store.projectPayload(next);
  assert.equal(payload.stats.tasks, 3);
  assert.equal(payload.stats.done, 1);
  assert.equal(payload.stats.doing, 1);
  assert.equal(payload.stats.blocked, 1);
  assert.equal(payload.framework.tasks[2].blocker, '等消息通道');
  assert.equal(payload.framework.tasks[2].assignee, '小林');
});

test('智能体项目变更：跨阶段更新时保留已有任务执行信息', async () => {
  const doc = await store.createProject({ idea: '做一个知识点学习工具' });
  let current = await store.saveFramework(doc, {
    modules: [{ id: 'M1', name: '知识点库', responsibility: '维护知识点', outOfScope: ['不做社交'] }],
    tech: [{ name: 'Node', why: '简单' }],
    interfaces: [{ id: 'I1', module: 'M1', name: '获取知识点', method: 'GET', path: '/knowledge-points' }],
    tasks: [{ id: 'T1', module: 'M1', title: '知识点列表', estimate: 2 }],
  });
  current = await store.saveTasks(current, [{
    ...current.framework.tasks[0], status: 'doing', blocker: '等接口确认',
    assignee: 'alice', branch: 'feat/knowledge-list', issue: 17,
    note: '实现中', aiRun: { status: 'completed', commit: 'abc123' },
  }]);

  const next = await store.applyProjectChange(current, {
    summary: {
      users: '在校学生', goal: '通过对话理解知识点',
      inScope: ['收藏知识点'], outOfScope: ['不做社交'], constraints: ['两周试水'], success: ['可收藏知识点'],
    },
    framework: {
      modules: [
        { id: 'M1', name: '知识点库', responsibility: '维护知识点和收藏', outOfScope: ['不做社交'] },
        { id: 'M2', name: '收藏列表', responsibility: '展示已收藏内容', outOfScope: ['不做分组'] },
        { id: 'M3', name: '学习对话', responsibility: '讲解知识点', outOfScope: ['不做社交'] },
      ],
      tech: [{ name: 'Node', why: '简单' }],
      interfaces: [
        { id: 'I1', module: 'M1', name: '获取知识点', method: 'GET', path: '/knowledge-points' },
        { id: 'I2', module: 'M1', name: '收藏知识点', method: 'POST', path: '/knowledge-points/:id/favorite' },
        { id: 'I3', module: 'M2', name: '收藏列表', method: 'GET', path: '/favorites' },
      ],
      tasks: [
        { id: 'T1', module: 'M1', title: '知识点列表', estimate: 2 },
        { id: 'T2', module: 'M1', title: '收藏知识点', estimate: 3 },
      ],
    },
    architecture: {
      layers: [{ name: '界面层', responsibility: '展示学习与收藏界面', folders: ['src/pages'] }],
      folders: [{ path: 'src/pages', purpose: '页面' }],
      decisions: [{ question: '如何存收藏？', choice: '本地存储', why: '试水成本低' }],
    },
    impactedStages: ['clarify', 'framework', 'architecture', 'progress'],
    impact: ['增加收藏需求、接口和任务'],
    questions: [],
  });

  assert.equal(next.clarify.summary.goal, '通过对话理解知识点');
  assert.equal(next.clarify.status, 'ready');
  assert.equal(next.framework.status, 'draft');
  assert.equal(next.architecture.status, 'draft');
  assert.equal(next.project.step, 'clarify');
  assert.equal(next.framework.tasks.find((task) => task.id === 'T1').status, 'doing');
  assert.equal(next.framework.tasks.find((task) => task.id === 'T1').blocker, '等接口确认');
  assert.equal(next.framework.tasks.find((task) => task.id === 'T1').assignee, 'alice');
  assert.equal(next.framework.tasks.find((task) => task.id === 'T1').branch, 'feat/knowledge-list');
  assert.equal(next.framework.tasks.find((task) => task.id === 'T1').issue, 17);
  assert.equal(next.framework.tasks.find((task) => task.id === 'T1').note, '实现中');
  assert.equal(next.framework.tasks.find((task) => task.id === 'T1').aiRun.status, 'pr_open');
  assert.equal(next.framework.tasks.find((task) => task.id === 'T1').aiRun.commit, 'abc123');
  assert.equal(next.framework.tasks.some((task) => task.id === 'T2'), true);
  assert.match(next.progress.decisions[0].text, /变更已应用/);
});

test('旧 store 保存保留 schema v2 未知字段且不降级', async () => {
  const doc = await store.createProject({ idea: '一个支持后续 Agent 迁移的验证项目' });
  const path = join(store.V2_DIR, doc.project.id + '.json');
  const raw = JSON.parse(await readFile(path, 'utf8'));
  const extension = {
    schemaVersion: 2,
    rev: 7,
    policy: { mode: 'review' },
    artifactVersions: { requirements: { rev: 4 } },
    baseline: { revs: { requirements: 4 } },
    agent: { threads: ['t_fixture'] },
  };
  await writeFile(path, JSON.stringify({ ...raw, ...extension }));
  await store.updateProject(doc.project.id, (current) => { current.project.name = '已更新名称'; });
  const saved = await store.readProject(doc.project.id);
  assert.equal(saved.schemaVersion, 2);
  assert.equal(saved.project.name, '已更新名称');
  assert.equal(saved.rev, 8);
  for (const key of ['policy', 'artifactVersions', 'baseline', 'agent']) assert.deepEqual(saved[key], extension[key]);

  const legacy = await store.createProject({ idea: '一个用于验证旧版 schema 行为的项目' });
  assert.equal((await store.readProject(legacy.project.id)).schemaVersion, 2);
});

test('带 baseUpdatedAt 的旧快照检测冲突且不覆盖新值', async () => {
  const created = await store.createProject({ idea: '用于验证并发项目写入冲突' });
  const stale = await store.readProject(created.project.id);
  stale.baseUpdatedAt = stale.project.updatedAt;
  await store.updateProject(created.project.id, (current) => { current.project.name = '新值'; });
  stale.project.name = '过期值';
  await assert.rejects(() => store.saveProject(stale), (error) => error.status === 409 && error.detail?.code === 'PROJECT_WRITE_CONFLICT');
  assert.equal((await store.readProject(created.project.id)).project.name, '新值');
});

test('想法：创建、保存分析、转入主工作区时带上结论', async () => {
  const idea = await store.createIdea({ idea: '做一个帮小区邻居团购的小程序', name: '邻里团购' });
  assert.match(idea.id, /^i_[0-9a-f]{8}$/);
  assert.equal(idea.status, 'draft');

  await store.saveIdeaAnalysis(idea.id, {
    verdict: 'go', summary: '可以做，先只做一个小区', targetUsers: '邻居',
    suggestedScope: ['下单'], notNow: ['配送'], risks: ['团长不稳定'], reasons: ['需求真实'],
    nextSteps: ['找 3 个邻居试用'], successSignals: ['一周开一团'],
  });
  const analyzed = await store.readIdea(idea.id);
  assert.equal(analyzed.status, 'analyzed');
  assert.equal(analyzed.analysis.verdict, 'go');

  const project = await store.createProjectFromIdea(analyzed);
  assert.equal(project.project.step, 'framework');
  assert.equal(project.project.origin.kind, 'idea');
  assert.equal(project.project.origin.ideaId, idea.id);
  assert.equal(project.clarify.summary.users, '邻居');
  assert.equal(project.clarify.status, 'confirmed');

  await store.markIdeaTransferred(idea.id, project.project.id);
  const moved = await store.readIdea(idea.id);
  assert.equal(moved.status, 'transferred');
  assert.equal(moved.projectId, project.project.id);
  const list = await store.listIdeas();
  assert.equal(list.find((x) => x.id === idea.id).verdict, 'go');
});

test('架构：保存分层/目录/决策，并确认状态', async () => {
  const doc = await store.createProject({ idea: '做一个团队周报填写与汇总工具' });
  const saved = await store.saveArchitecture(doc, {
    layers: [{ name: '界面', responsibility: '页面与交互', folders: ['src/pages'] }],
    folders: [{ path: '/src/pages', purpose: '页面' }, { path: 'src/data', purpose: '数据' }],
    decisions: [{ question: '用什么存储？', choice: 'JSON 文件', why: '先跑通' }],
  });
  assert.equal(saved.architecture.layers.length, 1);
  assert.equal(saved.architecture.folders[0].path, 'src/pages');
  assert.equal(saved.architecture.status, 'draft');
  saved.architecture.status = 'confirmed';
  const next = await store.saveProject(saved);
  assert.equal(next.architecture.status, 'confirmed');
  assert.equal(store.projectPayload(next).architecture.decisions.length, 1);
});
