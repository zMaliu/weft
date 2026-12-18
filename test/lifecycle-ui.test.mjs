import './helpers/env.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { overviewHTML } from '../public/overview.js';
import { runtimeHTML,runtimeTargets } from '../public/runtime.js';
import { createClarifyStep } from '../public/clarify.js';
import { createArchitectureStep } from '../public/architecture.js';
import { createTeamPanel } from '../public/team.js';
import {openPullTarget} from '../public/scaffold.js';
import {agentHTML,bindAgent} from '../public/agent.js';
import {boardHTML} from '../public/board.js';
import {createProgressStep,pullSyncNotice} from '../public/progress.js';
import {issueImportHTML} from '../public/issue-import.js';
import {modelUsageOverview} from '../public/model-usage.js';
import {checkRecordHTML} from '../public/checks.js';
import {changeComparisonHTML} from '../public/change-history.js';

test('项目会话优先，仍提供手动进入阶段的入口', () => {
  const html = overviewHTML({ project: { step: 'framework' }, access: { role: 'owner' } }, { focus: 'architecture' });
  assert.ok(html.indexOf('Weft 智能体') < html.indexOf('软件生命周期'));
  assert.match(html, /value="architecture" selected/);
  assert.match(html, /data-open-stage="clarify"><span/);
  assert.match(html, /data-open-stage="progress" disabled/);
  assert.match(html, /data-dialogue-send disabled/);
  assert.match(createClarifyStep({ data: () => ({ clarify: { status: 'asking' } }) }).html(), /手动填写需求/);
});

test('总览说明框架生成的前置条件，负责人可从接口阶段为导入仓库创建框架 PR',()=>{
  const data={project:{step:'architecture',origin:{kind:'github'}},access:{role:'owner'}};
  assert.match(overviewHTML(data),/data-generate-scaffold disabled[\s\S]*先在「团队与权限」中关联 GitHub[\s\S]*data-scaffold-team/);
  data.github={fullName:'fixture/web-app'};
  assert.match(overviewHTML(data),/data-generate-scaffold disabled[\s\S]*确认需求、功能、接口和架构/);
  data.delivery={baseline:{}};
  const architecture=()=>createArchitectureStep({job:()=>null,data:()=>data}).html();
  assert.match(overviewHTML(data),/data-generate-scaffold>按需求生成初版框架/);
  assert.match(architecture(),/data-action="scaffold">生成初版代码框架/);
  data.scaffold={status:'pr_open',pr:5,prUrl:'https://github.com/fixture/web-app/pull/5'};
  assert.match(overviewHTML(data),/在 GitHub 打开 PR #5/);
  assert.doesNotMatch(architecture(),/data-force/);
  data.scaffold.status='closed';
  assert.match(architecture(),/初版框架 PR 已关闭[\s\S]*data-force="1"/);
  data.access.role='member';
  assert.doesNotMatch(architecture(),/data-force/);
});

test('框架交付卡使用当前 PR 提交，旧仓库或关闭 PR 不提供检查入口',()=>{
  const stale='a'.repeat(40),fresh='b'.repeat(40);
  const data={project:{step:'progress'},access:{role:'owner'},github:{fullName:'fixture/web',
    pulls:[{number:12,state:'open',head:'weft/scaffold',headSha:fresh}]},
    scaffold:{status:'pr_open',pr:12,commit:stale,prUrl:'https://github.com/fixture/web/pull/12'}};
  let html=overviewHTML(data);
  assert.match(html,/初版框架 · 待审核[\s\S]*bbbbbbbbbbbb[\s\S]*data-scaffold-review[\s\S]*data-scaffold-preview/);
  assert.doesNotMatch(html,/aaaaaaaaaaaa/);
  assert.deepEqual(openPullTarget(data,12,fresh),{pr:12,commit:fresh,branch:'weft/scaffold'});
  assert.equal(openPullTarget(data,12,stale),null);
  assert.doesNotMatch(overviewHTML({...data,access:{role:'member'}}),/data-scaffold-preview/);
  data.scaffold.prUrl='https://github.com/fixture/old/pull/12';
  assert.match(overviewHTML(data),/来自先前关联的仓库/);
  assert.doesNotMatch(overviewHTML(data),/data-scaffold-preview/);
  data.scaffold.prUrl='https://github.com/fixture/web/pull/12';
  data.github.pulls[0].state='closed';
  assert.doesNotMatch(overviewHTML(data),/data-scaffold-preview/);
});

test('未启用工作区时展示所选框架 PR，旧链接需显式选择新目标',()=>{
  const sha='b'.repeat(40),old='a'.repeat(40);
  const data={project:{},access:{role:'owner'},github:{fullName:'fixture/web',defaultBranch:'main',
    pulls:[{number:12,state:'open',head:'weft/scaffold',headSha:sha}]}};
  const state={selection:'pr:12:'+sha,requested:{number:12,head:'weft/scaffold',headSha:sha}};
  assert.match(runtimeHTML(data,state),/PR #12 · weft\/scaffold[\s\S]*启用并同步工作区[\s\S]*选中的 PR 提交/);
  data.workspace={enabled:true};
  const html=runtimeHTML(data,{staleLink:{pr:12,commit:old}});
  assert.match(html,/找不到链接中的 PR 提交[\s\S]*请选择当前版本[\s\S]*data-runtime-action="start" disabled/);
  assert.doesNotMatch(html,/data-check-form/);
});

test('团队面板向项目负责人和管理员提供关联已有仓库的入口',()=>{
  const data={project:{},team:{members:[]},framework:{modules:[]},access:{canManageTeam:true}};
  const render=(workspaceAdmin=true)=>createTeamPanel({data:()=>data,workspaceAdmin:()=>workspaceAdmin}).html();
  assert.match(render(),/data-team-repo[\s\S]*关联已有仓库/);
  assert.doesNotMatch(render(false),/data-team-repo/);
  data.project.archived=true;
  assert.doesNotMatch(render(),/data-team-repo/);
});

test('项目成员第一次进入时可以确认分工，且不会被团队检查拦住',()=>{
  const data={project:{step:'progress'},team:{githubSyncedAt:'2026-12-18T00:00:00Z'},
    access:{role:'member',login:'fixture'},github:{fullName:'fixture/web'}};
  assert.match(overviewHTML(data),/可查看负责人分配的职责和编辑权限[\s\S]*data-team-review/);
  assert.match(overviewHTML(data),/data-open-stage="progress"/);
  assert.doesNotMatch(overviewHTML(data,{teamVisited:true}),/data-team-review/);
});

test('过期基线在总览、看板和审核中可见，旧审核无法从界面批准',()=>{
  const headSha='a'.repeat(40),baseSha='b'.repeat(40);
  const data={project:{step:'progress'},access:{role:'owner',canReview:true},team:{members:[]},
    delivery:{stale:true},baselineChanges:['requirements','interfaces'],
    taskBaselines:{T1:{state:'stale',changed:['requirements','interfaces']},T2:{state:'current'}},
    framework:{modules:[],tasks:[{id:'T1',title:'查询功能',status:'doing',pull:{number:7,state:'open',sha:headSha,repo:'owner/repo'}},
      {id:'T2',title:'报表功能',status:'doing'}]},
    github:{fullName:'owner/repo',pulls:[{number:7,state:'open',base:'main',headSha,baseSha}]},
    reviews:[{id:'rv_example',pr:7,status:'approved',base:'main',commit:headSha,baseCommit:baseSha,freshness:'draft'}]};
  const overview=overviewHTML(data);
  assert.match(overview,/需求、接口有更新[\s\S]*data-reconfirm-baseline[\s\S]*查看 1 项待核对交付/);
  assert.doesNotMatch(overviewHTML({...data,access:{role:'member'}}),/data-reconfirm-baseline/);
  const board=boardHTML(data,{selected:'T1',affected:true});
  assert.match(board,/data-board-affected aria-pressed="true"/);
  assert.match(board,/原交付基线待核对[\s\S]*需核对 需求、接口/);
  assert.doesNotMatch(board,/报表功能/);
  const render=()=>createProgressStep({data:()=>data,taskEdits:()=>new Map(),job:()=>null,
    progressView:()=>'code',workspaceAdmin:()=>true}).html();
  assert.match(render(),/data-action="review-pr" data-pr="7" disabled/);
  assert.doesNotMatch(render(),/data-action="(?:approve|merge)-review"/);
  data.delivery={baseline:{}};
  data.reviews[0].freshness='scope';
  assert.match(render(),/重新 AI 审核[\s\S]*关联工作项的审核范围已变化/);
  assert.doesNotMatch(render(),/data-action="merge-review"/);
  data.reviews[0].freshness='current';
  assert.match(render(),/data-action="merge-review"[^>]*>发起合并审批/);
  data.access.canReview=false;
  assert.doesNotMatch(render(),/data-action="merge-review"/);
  data.access.canReview=true;
  data.github.pulls[0].baseSha='c'.repeat(40);
  assert.doesNotMatch(render(),/data-action="merge-review"/);
});

test('迭代速度使用完成时的点数，明确不计算旧迭代',()=>{
  const data={project:{},access:{role:'member'},team:{},framework:{tasks:[],modules:[]},board:{activity:[],plans:[
    {kind:'sprint',name:'第一轮',status:'done',completedAt:'2026-12-01',completion:{items:1,points:3}},
    {kind:'sprint',name:'第二轮',status:'done',completedAt:'2026-12-15',completion:{items:2,points:8}},
    {kind:'sprint',name:'旧迭代',status:'done',completedAt:'2026-11-10'},
    {kind:'release',name:'发布',status:'done',completedAt:'2026-12-10',completion:{items:9,points:30}},
  ]}};
  const html=boardHTML(data,{});
  assert.match(html,/迭代交付速度[\s\S]*最近 2 次迭代平均 5\.5 点[\s\S]*1 次旧迭代缺少完成时的点数[\s\S]*第二轮[\s\S]*8 点/);
  assert.match(html,/<select name="sprint"[^>]*>[\s\S]*?<option\s*>旧迭代<\/option><\/select>/);
});

test('基线提示只预填空闲会话，保留草稿和待回答的问题',()=>{
  function fixture(state){
    const message={value:state.draft||'',focus(){}};
    const button={addEventListener(_event,handler){this.click=handler;}};
    const notices=[];
    const nodes={'[data-agent-send]':{message,elements:{action:{}}},'[data-reconfirm-baseline]':button,
      '[data-agent-count]':{},'.desk-feed':{scrollHeight:0}};
    bindAgent({querySelector:s=>nodes[s],querySelectorAll:()=>[]},state,{project:{id:'p_demo'},access:{role:'owner'}},
      {notify:value=>notices.push(value)});
    return {click:()=>button.click(),message,notices};
  }
  const empty={};
  fixture(empty).click();
  assert.match(empty.draft,/提交当前版本的基线确认请求/);
  const draft={draft:'请保留我的草稿'};
  const busy=fixture(draft);
  busy.click();
  assert.equal(draft.draft,'请保留我的草稿');
  assert.match(busy.notices[0],/保留输入框/);
  const waiting={snapshot:{run:{status:'waiting_user'},pending:{questions:[{id:'q_example'}]}}};
  const pending=fixture(waiting);
  pending.click();
  assert.equal(pending.message.value,'');
  assert.match(pending.notices[0],/事项待处理/);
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

test('会话列出已保存产物、具体交付证据与待确认的版本',()=>{
  const snapshot={thread:{},run:{status:'waiting_approval'},events:[
    {seq:4,type:'tool.result',data:{ok:true,name:'apply_design_change',summary:'已保存项目产物变更',
      artifacts:[{name:'requirements',rev:2},{name:'tasks',rev:4}],data:{beforeRev:5,changeRev:6,baselineState:{stale:true}}}},
    {seq:5,type:'tool.result',data:{ok:true,name:'implement_task',summary:'已创建待审核 PR',
      data:{pull:{number:17,commit:'a'.repeat(40),branch:'<feature>',taskId:'T14',check:{status:'failed',exitCode:1}}}}},
    {seq:6,type:'tool.result',data:{ok:true,name:'review_pr',summary:'已保存独立审核',
      data:{review:{pr:17,commit:'a'.repeat(40),verdict:'needs_work',summary:'<补充检查>'}}}},
    {seq:7,type:'tool.result',data:{ok:true,name:'start_preview',summary:'Web 预览已启动',
      data:{preview:{pr:17,branch:'feature',commit:'a'.repeat(40)}}}},
    {seq:8,type:'tool.result',data:{ok:true,name:'run_checks',checkId:'ck_aabbccdd',data:{check:{
      id:'ck_aabbccdd',status:'failed',exitCode:1,pr:17,branch:'feature',commit:'a'.repeat(40)}}}},
  ],pending:{approvals:[{kind:'baseline',summary:'确认修正后的接口',details:{tool:'request_baseline',rev:6,
    artifacts:[{name:'interfaces',rev:2}],changes:[{artifact:'interfaces',summary:'v1 → v2'}],
    risks:['<受影响的交付>'],tasksCount:4,nextSteps:'批准后仍有 1 项待确认'}}]}};
  const view=role=>agentHTML({snapshot},{project:{step:'progress'},access:{role},workspace:{enabled:true}});
  const html=view('owner');
  assert.match(html,/需求 · v2[\s\S]*工作项 · v4[\s\S]*重新确认基线[\s\S]*data-agent-compare="4"/);
  assert.match(html,/PR #17 · <code>aaaaaaaaaaaa<\/code>[\s\S]*&lt;feature&gt;[\s\S]*隔离检查未通过 · 退出码 1/);
  assert.match(html,/data-evidence-task="T14"[\s\S]*data-evidence-review="17"[\s\S]*data-evidence-preview="5"/);
  assert.match(html,/AI 建议返修 · &lt;补充检查&gt;/);
  assert.match(html,/Web 预览已启动[\s\S]*data-evidence-preview="7"/);
  assert.equal(html.match(/class="check-record"/g).length,1);
  assert.match(html,/确认修正后的接口[\s\S]*接口 · v2[\s\S]*v1 → v2[\s\S]*当前 4 个工作项[\s\S]*&lt;受影响的交付&gt;[\s\S]*data-baseline-snapshot/);
  assert.match(html,/value="approved"[^>]*>确认接口/);
  assert.doesNotMatch(view('member'),/data-agent-approval/);
});

test('合并审批展示提交、检查和预览，只有负责人可以提交决定',()=>{
  const snapshot={thread:{},run:{status:'waiting_approval',fixedTool:'merge_pr'},pending:{approvals:[
    {kind:'merge',details:{tool:'merge_pr',guard:{pr:7,branch:'feature',baseBranch:'main',head:'a'.repeat(40),
      base:'b'.repeat(40),title:'<完成查询>',verdict:'needs_work',partial:true,findingsCount:2,reviewSummary:'<需核对>',
      githubChecks:[{name:'<CI>',status:'completed',conclusion:'success'}],preview:{running:true,current:true},
      needsNote:true,reasons:['AI 建议返修']}}}
  ]}};
  const view=role=>agentHTML({snapshot},{project:{step:'progress'},access:{role},workspace:{enabled:true}});
  const html=view('owner');
  assert.match(html,/PR #7 · &lt;完成查询&gt;[\s\S]*源提交 <code>aaaaaaaaaaaa<\/code>[\s\S]*目标提交 <code>bbbbbbbbbbbb<\/code>/);
  assert.match(html,/AI 建议返修<\/strong> · 2 条发现 · 仅覆盖部分变更 · &lt;需核对&gt;/);
  assert.match(html,/&lt;CI&gt; · 通过[\s\S]*此 PR 提交正在预览[\s\S]*data-evidence-review="7"[\s\S]*data-approval-preview/);
  assert.match(html,/value="approved" disabled>通过并合并/);
  assert.doesNotMatch(view('member'),/data-agent-approval|通过并合并/);
  snapshot.run.status='interrupted';
  snapshot.pending.approvals=[];
  assert.match(view('owner'),/合并审批已中断[\s\S]*data-agent-run="cancel"/);
  assert.doesNotMatch(view('owner'),/data-agent-run="continue"/);
});

test('代码审核可找回未登记的合并，结果能在审核和会话中核对',()=>{
  const approved={id:'rv_partial',status:'approved',pr:7,commit:'a'.repeat(40),base:'main',
    human:{approved:true,via:'approval',approvalId:'ap_12345678'}};
  const data={project:{step:'progress'},access:{role:'owner',canReview:true},team:{members:[]},
    framework:{tasks:[],modules:[]},github:{fullName:'owner/repo',pulls:[]},reviews:[approved]};
  const render=()=>createProgressStep({data:()=>data,taskEdits:()=>new Map(),job:()=>null,
    progressView:()=>'code',workspaceAdmin:()=>true}).html();
  assert.match(render(),/已批准，合并结果未登记[\s\S]*data-sync-review-results/);
  data.access.role='member';
  assert.doesNotMatch(render(),/data-sync-review-results/);
  data.access.role='owner';
  data.reviews.unshift({...approved,id:'rv_result',status:'merged',mergeCommit:'f'.repeat(40),mergedAt:'2026-12-18T00:00:00.000Z'});
  data.reviewAudit=[{review:'rv_result',action:'merge_synced'}];
  assert.match(render(),/最近合并 · 1[\s\S]*data-merged-pr="7"[\s\S]*ffffffffffff[\s\S]*从 GitHub 同步/);
  assert.doesNotMatch(render(),/data-sync-review-results/);
  const snapshot={thread:{},run:{id:'r_fixture',status:'interrupted',fixedTool:'merge_pr'},
    events:[{type:'approval.decided',runId:'r_fixture',actor:{login:'owner'},data:{status:'approved',id:'ap_12345678'}}]};
  const html=agentHTML({snapshot},data);
  assert.match(html,/已补登记合并[\s\S]*合并结果已从 GitHub 同步[\s\S]*data-evidence-review="7"/);
  assert.doesNotMatch(html,/请先在代码审核同步/);
  assert.match(html,/data-agent-run="cancel">结束这次运行/);
  assert.deepEqual(pullSyncNotice({recovered:[7],unresolved:[8],unavailable:[9]}),{
    message:'已补登记 1 个 PR 的合并结果。还有 1 个 PR 未确认匹配的合并。暂时无法读取 1 个 PR，请重试',tone:'bad'
  });
});

test('版本比较局限于所选产物并按字段展开，保留未填写与 HTML 转义',()=>{
  const before={requirements:{goal:'仅浏览',users:'开发者'},tasks:[{id:'T1',title:'验收',pull:{number:6}}]};
  const after={requirements:{goal:'<新增功能>',users:'开发者'},tasks:[{id:'T1',title:'验收',acceptance:['核对页面'],pull:{number:17}}]};
  const html=changeComparisonHTML(before,after,['requirements','tasks']);
  assert.match(html,/2 处字段变化[\s\S]*项目目标[\s\S]*修改前[\s\S]*仅浏览[\s\S]*修改后[\s\S]*&lt;新增功能&gt;[\s\S]*T1 · 验收标准[\s\S]*未填写[\s\S]*核对页面/);
  assert.doesNotMatch(html,/开发者|<新增功能>|number/);
  assert.doesNotMatch(changeComparisonHTML(before,after,['requirements']),/T1/);
  const single=changeComparisonHTML({},after,['requirements'],false);
  assert.match(single,/目标用户[\s\S]*开发者/);
  assert.match(single,/项目目标[\s\S]*&lt;新增功能&gt;/);
  assert.doesNotMatch(single,/修改前|修改后/);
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
