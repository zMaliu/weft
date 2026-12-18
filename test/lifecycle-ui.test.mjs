import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { overviewHTML } from '../public/overview.js';
import { runtimeHTML,runtimeTargets } from '../public/runtime.js';
import { createClarifyStep } from '../public/clarify.js';
import {agentHTML} from '../public/agent.js';
import {issueImportHTML} from '../public/issue-import.js';
import {modelUsageOverview} from '../public/model-usage.js';
import {checkRecordHTML} from '../public/checks.js';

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
  assert.match(runtimeHTML(data, { selection: 'branch:feature/web' }), /value="branch:feature\/web" selected/);
  assert.match(runtimeHTML(data), /data-runtime-action="start"/);
  const preview = { running: true, url: '/p/p_demo/' + 'x'.repeat(43) + '/', branch: 'feature/web' };
  const html = runtimeHTML(data, { preview });
  assert.match(html, /data-runtime-action="stop"/);
  assert.match(html, /data-runtime-target/);
  assert.match(runtimeHTML(data,{preview,selection:'branch:main'}),/切换版本并运行/);
  assert.match(html, /<iframe[^>]+sandbox="allow-scripts"[^>]+referrerpolicy="no-referrer"/);
  assert.doesNotMatch(runtimeHTML({ ...data, access: { role: 'member' } }, { preview }), /data-runtime-action="stop"/);
  assert.doesNotMatch(runtimeHTML(data, { preview: { ...preview, url: 'https://example.com/' } }), /<iframe/);
  assert.match(runtimeHTML(data, { error: '<script>error</script>' }), /&lt;script&gt;/);
});

test('Web 运行区分同名分支和 PR，当前提交与新提交都明确标记',()=>{
  const previous='a'.repeat(40), next='b'.repeat(40);
  const data={access:{role:'owner'},workspace:{enabled:true},github:{defaultBranch:'main',branches:[{name:'feature'}],
    pulls:[{number:7,state:'open',head:'feature',headSha:next}]}};
  const preview={running:true,url:'/p/p_demo/'+'x'.repeat(43)+'/',branch:'feature',commit:previous,pr:7};
  const state={preview,requested:{number:7,head:'feature',headSha:next},selection:'pr:7:'+next};
  const {targets,selected}=runtimeTargets(data,state);
  assert.equal(targets.get('branch:feature').commit,undefined);
  assert.equal(targets.get(selected).commit,next);
  const html=runtimeHTML(data,state);
  assert.match(html,/PR #7 · feature · bbbbbbbb/);
  assert.match(html,/PR #7 · feature<\/strong> <code>aaaaaaaaaaaa/);
  assert.match(html,/GitHub 有较新的提交/);
});

test('隔离检查展示退出码和输出，负责人可运行与下载日志',()=>{
  const data={access:{role:'owner'},github:{defaultBranch:'main'},workspace:{enabled:true}};
  assert.match(runtimeHTML(data),/data-check-form/);
  assert.doesNotMatch(runtimeHTML({...data,access:{role:'member'}}),/data-check-form/);
  assert.doesNotMatch(runtimeHTML({...data,project:{archived:true}}),/data-check-form/);
  const check={id:'ck_aabbccdd',status:'failed',hasLog:true,outputTail:'<script>test</script>',command:'npm test',exitCode:1,commit:'a'.repeat(40)};
  const owner=checkRecordHTML(check,'p_demo',true);
  assert.match(owner,/未通过[\s\S]*退出码 1[\s\S]*&lt;script&gt;test/);
  assert.match(owner,/href="\/api\/v2\/project\/checks\/ck_aabbccdd\/log\?project=p_demo"/);
  assert.doesNotMatch(owner,/<script>/);
  assert.doesNotMatch(checkRecordHTML(check,'p_demo',false),/下载日志/);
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

test('代答说明与审批卡显示发起人，按 GitHub ID 识别改名后的成员',()=>{
  const snapshot={thread:{},run:{status:'waiting_user',actor:{id:21,login:'old-name'}},
    pending:{questions:[{id:'q_demo',questions:[{id:'q1',question:'继续吗？',options:[],allowCustom:true}]}]}};
  const view=access=>agentHTML({snapshot},{project:{},access});
  assert.match(view({role:'owner',id:17,login:'owner'}),/代答[\s\S]*old-name/);
  assert.match(view({role:'member',id:21,login:'new-name'}),/>发送回答<\/button>/);
  assert.doesNotMatch(view({role:'member',id:25,login:'old-name'}),/>发送回答<\/button>/);
  snapshot.pending={approvals:[{kind:'custom',title:'确认范围',summary:'仅确认预览方案',details:{tool:'request_approval'}}]};
  assert.match(view({role:'owner',login:'owner'}),/确认范围[\s\S]*发起人 old-name[\s\S]*仅确认预览方案[\s\S]*仍按发起人的权限执行/);
});

test('会话显示回答记录与删除影响，预览文本按纯文本处理',()=>{
  const snapshot={thread:{},run:{id:'r_test',status:'running'},events:[
    {type:'question.asked',actor:{},data:{questions:[{question:'应该支持什么？'}]}},
    {type:'question.answered',actor:{login:'tester'},data:{answers:[{selected:['项目看板'],custom:'支持移动端'}]}},
    {type:'approval.decided',actor:{login:'owner'},data:{status:'rejected',note:'先补齐验收'}},
  ],pending:{approvals:[{kind:'delete_repo',details:{tool:'delete_repo',fullName:'owner/repo',effects:['停止预览']}}]}};
  const view=role=>agentHTML({snapshot,preview:{runId:'r_test',text:'<b>实时回复</b>'}},{project:{},access:{role}});
  const owner=view('owner');
  assert.match(owner,/应该支持什么？/);
  assert.match(owner,/项目看板 · 支持移动端/);
  assert.match(owner,/已拒绝操作[\s\S]*先补齐验收/);
  assert.match(owner,/&lt;b&gt;实时回复&lt;\/b&gt;/);
  assert.match(owner,/owner\/repo[\s\S]*停止预览/);
  assert.match(owner,/value="approved" disabled>确认删除/);
  assert.doesNotMatch(view('member'),/data-agent-approval/);
});

test('Issue 列表限制重复选择，用量报告区分未计价及已删除项目',()=>{
  const html=issueImportHTML({page:1,module:'M1',selected:[43],listing:{hasNext:false,issues:[
    {number:42,title:'<危险标签>',taskId:'T42'},{number:43,title:'准备演示'}
  ]}},[{id:'M1',name:'首页'}]);
  assert.match(html,/value="42" disabled/);
  assert.match(html,/value="43" checked/);
  assert.match(html,/&lt;危险标签&gt; <small>已关联 T42/);
  assert.match(html,/data-issue-page="2" disabled/);
  const report=modelUsageOverview({length:7,limit:10000,pricingConfigured:false,scopeCount:2,
    days:[{day:'2026-12-18',totalTokens:5000,cost:{nanoByCurrency:{USD:1540000}}}],scopes:[
      {name:'示例',scope:'p_aabbccdd',available:true,totalTokens:100,calls:1,cost:{unpricedCalls:1}},
      {name:'已移除的项目或想法',scope:'p_aabbccde',available:false,totalTokens:80,calls:1}
    ]});
  assert.match(report,/href="#\/p\/p_aabbccdd"/);
  assert.doesNotMatch(report,/href="#\/p\/p_aabbccde"/);
  assert.match(report,/USD 0\.00154/);
  assert.match(report,/1 次未计价/);
});
