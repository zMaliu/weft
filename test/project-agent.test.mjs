import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { createProject, readProject } from '../src/v2/store.mjs';
import { turn, decide } from '../server/project-agent.mjs';

async function project() {
  const doc = await createProject({ idea: '为小团队开发一个轻量项目协作工具', name: '测试项目', actor: { login: 'owner', name: 'Owner', id: 1 } });
  return doc.project.id;
}
const reply = (edits = {}, text = '已分析需求。') => async () => ({ content: JSON.stringify({ reply: text, edits }) });
const owner = () => true;

test('讨论只写入会话，多轮内容可用于后续上下文', async () => {
  const id = await project();
  const doc = await readProject(id);
  await turn(doc, { message: '用户主要是谁？', mode: 'discuss', actor: 'owner', authorize: owner, generate: reply({}, '请补充目标用户。') });
  const stored = await readProject(id);
  assert.equal(stored.dialogue.length, 1);
  assert.equal(stored.clarify.summary, null);
  let prompt;
  await turn(stored, { message: '团队负责人', mode: 'discuss', actor: 'owner', authorize: owner, generate: async input => { prompt = input.messages[1].content; return { content: JSON.stringify({ reply: '收到。', edits: {} }) }; } });
  assert.match(prompt, /请补充目标用户/);
  assert.equal((await readProject(id)).dialogue.length, 2);
});

test('直接修改能跨模块增加需求、场景、模块、接口与任务', async () => {
  const id = await project();
  const doc = await readProject(id);
  const edits = {
    summary: { users: '小团队', goal: '跟踪项目任务', inScope: ['任务看板'], success: ['成员能更新状态'] },
    scenarios: [{ id: 's1', module: 'tasks', title: '成员更新任务', description: '打开看板并更新状态', priority: 'P0' }],
    modules: [{ id: 'tasks', name: '任务管理', responsibility: '管理任务状态', outOfScope: [], reviewChecklist: [] }],
    interfaces: [{ id: 'i1', module: 'tasks', name: '更新任务', method: 'PATCH', path: '/api/tasks/{id}', request: '{}', response: '{}', auth: 'member', errors: [], version: '1', idempotent: false }],
    tasks: [{ id: 't1', module: 'tasks', title: '实现任务状态更新', estimate: 3, assignee: 'AI' }],
  };
  await turn(doc, { message: '增加任务看板和更新状态的能力', mode: 'change', actor: 'owner', authorize: owner, generate: reply(edits) });
  const saved = await readProject(id);
  assert.equal(saved.clarify.summary.goal, '跟踪项目任务');
  assert.equal(saved.scenarios[0].id, 's1');
  assert.equal(saved.framework.modules[0].id, 'tasks');
  assert.equal(saved.framework.interfaces[0].path, '/api/tasks/{id}');
  assert.equal(saved.framework.tasks[0].title, '实现任务状态更新');
});

test('审阅模式需负责人批准，批准后写入且草稿不可重复处理', async () => {
  const id = await project();
  const doc = await readProject(id);
  const edits = { summary: { users: '运营团队', goal: '管理项目', inScope: ['看板'] } };
  const { id: entry } = await turn(doc, { message: '把目标用户改成运营团队', mode: 'review', actor: 'owner', authorize: owner, generate: reply(edits) });
  assert.equal((await readProject(id)).clarify.summary, null);
  await decide(id, entry, true, owner);
  assert.equal((await readProject(id)).clarify.summary.users, '运营团队');
  await assert.rejects(decide(id, entry, true, owner), { status: 409 });
});

test('审阅草稿在项目变化后拒绝应用，无权限者不能直接写入', async () => {
  const id = await project();
  const doc = await readProject(id);
  const { id: entry } = await turn(doc, { message: '设置项目目标', mode: 'review', actor: 'owner', authorize: owner, generate: reply({ summary: { users: '开发者', goal: '组织开发', inScope: [] } }) });
  await turn(await readProject(id), { message: '更新其他需求', mode: 'change', actor: 'owner', authorize: owner, generate: reply({ summary: { users: '开发团队', goal: '建立协作流程' } }) });
  await assert.rejects(decide(id, entry, true, owner), { status: 409 });
  await assert.rejects(turn(await readProject(id), { message: '修改目标', mode: 'change', actor: 'member', authorize: () => false, generate: reply({ summary: { users: 'x', goal: 'y' } }) }), { status: 403 });
});

test('拒绝未授权字段、凭据与不完整接口，不污染项目', async () => {
  const id = await project();
  const doc = await readProject(id);
  await assert.rejects(turn(doc, { message: '加入模块', mode: 'change', actor: 'owner', authorize: owner, generate: reply({ project: { name: '越权' } }) }));
  await assert.rejects(turn(doc, { message: '密钥 sk-abcdefghijklmnop', mode: 'discuss', actor: 'owner', authorize: owner, generate: reply() }));
  const saved = await readProject(id);
  assert.equal(saved.project.name, '测试项目');
  assert.equal(saved.dialogue, undefined);
});

test('旧版智能体与需求修改入口统一接受单字符有效输入，纯空白仍拒绝', async () => {
  const { assistProject, proposeProjectChange } = await import('../src/ai/v2.mjs');
  await assert.rejects(assistProject({ question: ' ' }), error => error.code === 'AI_AGENT_QUESTION_REQUIRED' && error.message.includes('至少 1'));
  await assert.rejects(proposeProjectChange({ instruction: '\n' }), error => error.code === 'AI_CHANGE_REQUIRED' && error.message.includes('至少 1'));
  await assert.rejects(assistProject({ question: '好' }), error => error.status === 503);
  await assert.rejects(proposeProjectChange({ instruction: '改' }), error => error.status === 503);
});

test('HTTP 项目会话：单字输入经路由与后台任务成功落库（DeepSeek 使用本地 mock）', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'weft-agent-http-'));
  const previousEnv = Object.fromEntries(['DEEPSEEK_API_KEY','PORT','HOST','LOOM_GITHUB_SYNC_MS'].map(key => [key, process.env[key]]));
  const originalFetch = globalThis.fetch;
  let sentMessage = '';
  try {
    process.env.DEEPSEEK_API_KEY = 'unit-test-secret';
    process.env.PORT = '0';
    process.env.HOST = '127.0.0.1';
    process.env.LOOM_GITHUB_SYNC_MS = '0';
    globalThis.fetch = async (input, init) => {
      if (String(input).startsWith('https://api.deepseek.com/')) {
        const request = JSON.parse(init.body);
        sentMessage = request.messages.at(-1).content;
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ reply: '收到，我先了解一下。', edits: { summary: { users: '小团队', goal: '协作', inScope: [] } } }) } }], usage: {} }), { status: 200, headers: { 'content-type': 'application/json' } });
      }
      return originalFetch(input, init);
    };
    const { startServer } = await import('../server/index.mjs');
    const server = startServer();
    await new Promise(resolve => server.listening ? resolve() : server.once('listening', resolve));
    try {
      const base = 'http://127.0.0.1:' + server.address().port;
      const request = async (path, body) => {
        const response = await fetch(base + path, body ? { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) } : {});
        return { status: response.status, body: await response.json() };
      };
      const created = await request('/api/v2/projects', { idea: '创建一个便于小团队开展协作的工作台' });
      assert.equal(created.status, 201);
      const id = created.body.project.id;
      const started = await request('/api/v2/project/agent', { project: id, mode: 'change', message: '改' });
      assert.equal(started.status, 202);
      assert.notEqual(started.body.job.status, 'error');
      let result;
      for (let tries = 0; tries < 30; tries++) {
        result = await request('/api/ai/jobs/' + started.body.job.id);
        if (result.body.job.status !== 'running') break;
        await new Promise(resolve => setTimeout(resolve, 10));
      }
      assert.equal(result.body.job.status, 'done', JSON.stringify(result.body.job.error));
      assert.equal(sentMessage, '改');
      const saved = await readProject(id);
      assert.equal(saved.dialogue.at(-1).message, '改');
      assert.equal(saved.clarify.summary.goal, '协作');
    } finally {
      server.closeAllConnections?.();
      await new Promise(resolve => server.close(resolve));
    }
  } finally {
    globalThis.fetch = originalFetch;
    for (const [key, value] of Object.entries(previousEnv)) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
    await rm(dir, { recursive: true, force: true });
  }
});

test('关注阶段传给模型，任务安排保留执行状态且不重开已确认设计', async () => {
  const { updateProject } = await import('../src/v2/store.mjs');
  const id = await project();
  await updateProject(id, doc => {
    doc.project.step = 'progress';
    doc.clarify.status = 'confirmed';
    doc.framework.status = 'confirmed';
    doc.architecture.status = 'confirmed';
    doc.framework.modules = [{ id: 'web', name: 'Web' }];
    doc.framework.tasks = [{ id: 't1', module: 'web', title: '界面', status: 'blocked', blocker: '等待接口', branch: 'feature/web' }];
  });
  await turn(await readProject(id), {
    message: '把界面任务分配给 AI', mode: 'change', focus: 'progress', actor: 'owner', authorize: owner,
    generate: async ({ messages }) => {
      const context = JSON.parse(messages[1].content);
      assert.equal(context.focus, '开发与验证');
      assert.equal(context.lifecycle.architecture, 'confirmed');
      assert.equal(context.framework.tasks[0].blocker, '等待接口');
      return reply({ tasks: [{ id: 't1', module: 'web', assignee: 'AI' }] })();
    },
  });
  const saved = await readProject(id);
  assert.equal(saved.framework.tasks[0].assignee, 'AI');
  assert.equal(saved.framework.tasks[0].status, 'blocked');
  assert.equal(saved.framework.tasks[0].branch, 'feature/web');
  assert.equal(saved.architecture.status, 'confirmed');
  assert.equal(saved.project.step, 'progress');
});

test('智能体可先读取产物并安排计划，再返回待批准的变更，运行记录保留', async () => {
  const id = await project();
  let step = 0;
  const output = [ {tool:'get_artifact',name:'tasks'}, {tool:'update_plan',steps:['明确范围','修改需求']},
    {reply:'请审阅',edits:{summary:{goal:'可追踪的开发计划'}}} ];
  const { id: entry, runId } = await turn(await readProject(id), {
    message:'计划并修改目标', mode:'review', actor:'owner', authorize:owner,
    generate:async ({messages}) => {
      if (step===1) assert.deepEqual(JSON.parse(messages.at(-1).content), {toolResult:'[]'});
      return { content:JSON.stringify(output[step++]), usage:{totalTokens:100} };
    },
  });
  const before = await readProject(id);
  assert.equal(before.agentRuns.at(-1).id, runId);
  assert.equal(before.agentRuns.at(-1).usage, 300);
  assert.equal(before.agentRuns.at(-1).status, 'waiting_approval');
  assert.deepEqual(before.agentRuns.at(-1).steps.map(item => item.tool), ['get_artifact','update_plan']);
  assert.equal(before.clarify.summary, null);
  await decide(id,entry,true,owner);
  const after = await readProject(id);
  assert.equal(after.agentRuns.at(-1).status, 'completed');
  assert.equal(after.clarify.summary.goal, '可追踪的开发计划');
  assert.ok(after.delivery.versions.requirements.rev > before.delivery.versions.requirements.rev);
});

test('工具环耗尽不写入产物，并保留失败状态', async () => {
  const id = await project();
  await assert.rejects(turn(await readProject(id), {
    message:'看任务', mode:'review', actor:'owner', authorize:owner,
    generate:async () => ({content:'{"tool":"get_artifact","name":"tasks"}'}),
  }), {status:422});
  const saved = await readProject(id);
  assert.equal(saved.agentRuns.at(-1).steps.length,5);
  assert.equal(saved.agentRuns.at(-1).status,'failed');
  assert.equal(saved.dialogue,undefined);
});
