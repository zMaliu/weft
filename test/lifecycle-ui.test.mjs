import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { overviewHTML } from '../public/overview.js';
import { runtimeHTML } from '../public/runtime.js';
import { createClarifyStep } from '../public/clarify.js';
import {agentHTML} from '../public/agent.js';

test('项目会话优先，仍提供手动进入阶段的入口', () => {
  const html = overviewHTML({ project: { step: 'framework' }, access: { role: 'owner' } }, { focus: 'architecture' });
  assert.ok(html.indexOf('Weft 智能体') < html.indexOf('软件生命周期'));
  assert.match(html, /value="architecture" selected/);
  assert.match(html, /data-open-stage="clarify"><span/);
  assert.match(html, /data-open-stage="progress" disabled/);
  assert.match(html, /data-dialogue-send disabled/);
  assert.match(createClarifyStep({ data: () => ({ clarify: { status: 'asking' } }) }).html(), /手动填写需求/);
});

test('Web 运行提供分支配置、沙箱内嵌与角色限制', () => {
  const data = { access: { role: 'owner' }, github: { defaultBranch: 'main', branches: [{ name: 'feature/web' }] }, workspace: { enabled: true } };
  assert.match(runtimeHTML(data, { branch: 'feature/web' }), /value="feature\/web" selected/);
  assert.match(runtimeHTML(data), /data-runtime-action="start"/);
  const preview = { running: true, url: '/p/p_demo/' + 'x'.repeat(43) + '/', branch: 'feature/web' };
  const html = runtimeHTML(data, { preview });
  assert.match(html, /data-runtime-action="stop"/);
  assert.match(html, /<iframe[^>]+sandbox="allow-scripts"[^>]+referrerpolicy="no-referrer"/);
  assert.doesNotMatch(runtimeHTML({ ...data, access: { role: 'member' } }, { preview }), /data-runtime-action="stop"/);
  assert.doesNotMatch(runtimeHTML(data, { preview: { ...preview, url: 'https://example.com/' } }), /<iframe/);
  assert.match(runtimeHTML(data, { error: '<script>error</script>' }), /&lt;script&gt;/);
});

test('会话显示额度和用量来源，仅运行发起人或负责人可直接回答',()=>{
  const snapshot={thread:{},run:{status:'waiting_user',actor:{login:'sender'},usage:{totalTokens:30}},
    pending:{questions:[{id:'q_demo',questions:[{id:'q1',question:'确认目标',options:[],allowCustom:true}]}]},
    modelUsage:{day:'2026-12-18',limit:8000,days:[],today:{totalTokens:30,promptTokens:20,completionTokens:10,
      calls:2,unreportedCalls:1,sources:{conversation:{totalTokens:20},review:{totalTokens:10}}}}};
  const view=login=>agentHTML({snapshot},{project:{},access:{role:'member',login}});
  assert.match(view('sender'),/今日 30/);
  assert.match(view('sender'),/独立审核 · 10 Token/);
  assert.match(view('sender'),/1 次未收到用量/);
  assert.match(view('sender'),/>发送回答<\/button>/);
  assert.doesNotMatch(view('observer'),/>发送回答<\/button>/);
  assert.match(view('observer'),/btn--primary" disabled>发送<\/button>/);
});
