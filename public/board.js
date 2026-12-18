import {api,esc,downloadText} from './lib.js';
import {bindDeliveryJobs,deliveryJobsPanel} from './delivery-jobs.js';
import {importWorkItemsCSV,exportWorkItemsCSV} from './work-items-csv.js';
import {issueImportHTML,bindIssueImport} from './issue-import.js';
import {designNames,needsBaselineReview,reviewWarnings} from './delivery-review.js';
const states={todo:'待办',doing:'进行中',blocked:'阻塞',done:'完成'};
const types=['Epic','Story','Task','Bug'];
const kinds={sprint:'迭代',milestone:'里程碑',release:'发布'};
const planStatus={planned:'待开始',active:'进行中',done:'已完成'};
const options=(values,sel)=>values.map(value=>'<option '+(sel===value?'selected':'')+'>'+esc(value)+'</option>').join('');
export function boardHTML(data,s){
  const tasks=data.framework.tasks,board=data.board||{activity:[]};
  const member=data.access.login?.toLowerCase()||'本地用户',owner=data.access.role==='owner',canPlan=owner&&!data.project.archived;
  const activity=(board.activity||[]).slice().reverse();
  const inbox=activity.filter(e=>e.mentions?.includes(member)&&e.at>(board.read?.[member]||''));
  const affected=tasks.filter(t=>needsBaselineReview(data,t)).length;
  const matched=tasks.filter(t=>(!s.backlog||!t.sprint&&t.status!=='done')&&(!s.sprint||t.sprint===s.sprint)&&(!s.milestone||t.milestone===s.milestone)&&(!s.release||t.release===s.release)&&
    (!s.affected||needsBaselineReview(data,t))&&
    (!s.search||[t.id,t.title,t.assignee,t.type,t.release,t.note,...(t.acceptance||[])].some(k=>String(k||'').toLowerCase().includes(s.search.toLowerCase()))));
  const canEdit=t=>!data.project.archived&&(owner||data.access.editTasks?.includes(t.module));
  const selected=tasks.find(t=>t.id===s.selected)||(s.selected==='new'?{title:'',module:data.framework.modules[0]?.id,type:'Task',status:'todo',priority:'P1'}:null);
  const plans=board.plans||[];
  const f=(title,key)=>
    '<label>'+title+'<input name="'+key+'" '+(key==='due'?'type="date"':kinds[key]?'list="board-'+key+'"':'')+' value="'+esc(selected?.[key]||'')+'"></label>';
  const fields=selected&&canEdit(selected)?'<form class="board-editor" data-board-save><h3>'+esc(selected.id||'新工作项')+'</h3>'+
    f('标题','title')+'<label>类型<select name="type">'+options(types,selected.type||'Task')+'</select></label>'+
    '<label>状态<select name="status">'+Object.entries(states).map(([k,v])=>'<option value="'+k+'" '+(selected.status===k?'selected':'')+'>'+v+'</option>').join('')+'</select></label>'+
    '<label>优先级<select name="priority">'+options(['P0','P1','P2'],selected.priority||'P1')+'</select></label>'+
    '<label>点数<select name="estimate">'+options(['1','2','3','5','8'],String(selected.estimate||3))+'</select></label>'+
    (owner?'<label>模块<select name="module">'+data.framework.modules.map(m=>'<option value="'+esc(m.id)+'" '+(selected.module===m.id?'selected':'')+'>'+esc(m.name)+'</option>').join('')+'</select></label>'+
      '<label>负责人<select name="assignee">'+options([...new Set(['','AI',data.team.ownerLogin||data.team.owner||'',...(data.team.members||[]).map(m=>m.login||m.name),selected.assignee||''])],selected.assignee||'')+'</select></label>':'')+
    f('迭代','sprint')+f('里程碑','milestone')+f('发布','release')+f('截止日期','due')+f('父工作项编号','parent')+
    Object.keys(kinds).map(kind=>'<datalist id="board-'+kind+'">'+options(plans.filter(p=>p.kind===kind).map(p=>p.name),'')+'</datalist>').join('')+
    '<label>依赖编号（逗号分隔）<input name="dependsOn" value="'+esc((selected.dependsOn||[]).join(', '))+'"></label>'+
    f('阻塞原因','blocker')+f('开发分支','branch')+
    '<label class="board-wide">任务说明<textarea name="note" maxlength="2000">'+esc(selected.note||'')+'</textarea></label>'+
    '<label class="board-wide">验收标准（每行一条）<textarea name="acceptance">'+esc((selected.acceptance||[]).join('\n'))+'</textarea></label>'+
    '<button class="btn btn--primary">保存工作项</button></form>':'';
  const done=matched.filter(t=>t.status==='done');
  const durations=done.filter(t=>t.startedAt&&t.completedAt).map(t=>Math.max(0,(Date.parse(t.completedAt)-Date.parse(t.startedAt))/86400000));
  const avg=durations.length?(durations.reduce((a,b)=>a+b,0)/durations.length).toFixed(1)+' 天':'暂无数据';
  const grouped=key=>[...new Set(tasks.map(t=>t[key]).filter(Boolean))].map(v=>{
    const items=tasks.filter(t=>t[key]===v);
    return '<li>'+esc(v)+' <progress max="'+items.length+'" value="'+items.filter(t=>t.status==='done').length+'"></progress> '+items.filter(t=>t.status==='done').length+'/'+items.length+'</li>';
  }).join('')||'<li>未安排</li>';
  const day=new Date().toISOString().slice(0,10);
  const card=t=>'<button class="board-card" data-task="'+esc(t.id)+'"><small>'+esc(t.type||'Task')+' · '+esc(t.priority)+' · '+esc(t.id)+'</small><strong>'+esc(t.title)+'</strong><span>'+esc(t.assignee||'未分配')+(t.dependsOn?.length?' · '+t.dependsOn.length+' 项依赖':'')+(t.due&&t.due<day&&t.status!=='done'?' · 已逾期':'')+'</span>'+
    (needsBaselineReview(data,t)?'<span class="baseline-label">原交付基线待核对</span>':'')+'</button>';
  const selectedIndex=tasks.findIndex(t=>t.id===selected?.id);
  const handoff=selected?.id?'<section class="board-delivery"><h4>开发交接</h4>'+
    (selected.issue&&/^[a-z0-9_-]+\/[a-z0-9_.-]+$/i.test(data.github?.fullName||'')?
      '<p><a href="https://github.com/'+esc(data.github.fullName)+'/issues/'+Number(selected.issue)+'" target="_blank" rel="noopener">GitHub Issue #'+Number(selected.issue)+' ↗</a></p>':'')+
    (data.delivery?.baseline?'<button class="btn" data-handoff>下载开发说明</button>':'<p>确认开发基线后可下载开发说明。</p>')+
    (selected.pull?'<p>'+(/^[a-z0-9_.-]+\/[a-z0-9_.-]+$/i.test(selected.pull.repo)?'<a href="https://github.com/'+esc(selected.pull.repo)+'/pull/'+Number(selected.pull.number)+'" target="_blank" rel="noopener">PR #'+Number(selected.pull.number)+' ↗</a>':'PR #'+Number(selected.pull.number))+
      ' · '+esc(({open:'待审核',merged:'已合并',closed:'已关闭'})[selected.pull.state])+' · '+esc(selected.pull.sha.slice(0,7))+
      (selected.pull.repo!==data.github?.fullName?' · 原仓库 '+esc(selected.pull.repo):'')+'</p>':'')+
    (needsBaselineReview(data,selected)?'<p class="review-hint">请按当前设计核对 PR。原基线记录仍保留。'+
      (designNames(data.taskBaselines?.[selected.id]?.changed)?'需核对 '+esc(designNames(data.taskBaselines[selected.id].changed))+'。':'')+'</p>':'')+
    '<details data-task-evidence><summary>交付证据</summary><div data-evidence-result role="status"></div></details>'+
    (canEdit(selected)&&data.github?.fullName?'<form data-bind-pull><label>GitHub PR 编号 <input name="pr" type="number" min="1" required value="'+(Number(selected.pull?.number)||'')+'"></label><button class="btn">关联或刷新 PR</button></form>':'')+
    (canPlan?'<div class="board-rank">'+(selectedIndex>0?'<button class="btn" data-board-rank="'+esc(tasks[selectedIndex-1].id)+'">上移</button>':'')+
      (selectedIndex<tasks.length-1?'<button class="btn" data-board-rank="'+esc(tasks[selectedIndex+2]?.id||'')+'">下移</button>':'')+
      (selected.status==='todo'&&!selected.pull&&!selected.aiRun&&!selected.issue&&!selected.assignee?'<button class="btn btn--text" data-board-remove>移除未开始事项</button>':'')+'</div>':'')+deliveryJobsPanel+'</section>':'';
  return '<section class="board"><header><div><span class="eyebrow">项目协作</span><h2>工作项与交付计划</h2></div>'+
    '<details class="row-menu board-files"><summary>导入与导出</summary><div class="row-menu-list">'+
    '<button type="button" data-board-export>导出 JSON</button><button type="button" data-board-csv>导出 CSV</button>'+
    (canPlan?'<button type="button" data-board-template>下载 CSV 模板</button><button type="button" data-board-import>导入 JSON 或 CSV</button>'+
      (data.github?.fullName&&!data.github.repoMissing?'<button type="button" data-open-issues>从 GitHub 导入 Issue</button>':''):'')+
    '</div></details>'+
    (canPlan?'<input type="file" accept="application/json,text/csv,.json,.csv" data-board-file hidden><button class="btn btn--primary" data-task="new">新建工作项</button>':'')+'</header>'+
    (canPlan&&data.github?.fullName&&s.issueImport?issueImportHTML(s.issueImport,data.framework.modules):'')+
    '<form data-board-filter><input name="search" value="'+esc(s.search||'')+'" placeholder="搜索标题、编号或负责人"><select name="sprint" aria-label="迭代"><option value="">所有迭代</option>'+options([...new Set([...plans.filter(p=>p.kind==='sprint').map(p=>p.name),...tasks.map(t=>t.sprint).filter(Boolean)])],s.sprint)+'</select>'+
    '<select name="milestone" aria-label="里程碑"><option value="">所有里程碑</option>'+options([...new Set(tasks.map(t=>t.milestone).filter(Boolean))],s.milestone)+'</select>'+
    '<select name="release" aria-label="发布"><option value="">所有发布</option>'+options([...new Set(tasks.map(t=>t.release).filter(Boolean))],s.release)+'</select><button class="btn">筛选</button></form>'+
    '<div class="board-rank"><button class="btn" data-board-backlog aria-pressed="'+Boolean(s.backlog)+'">未排期工作</button>'+(s.backlog?'<span>'+matched.length+' 项未排期</span>':'')+
    (affected||s.affected?'<button class="btn" data-board-affected aria-pressed="'+Boolean(s.affected)+'">待核对基线 · '+affected+'</button>':'')+'</div>'+
    '<div class="board-metrics"><span>已完成 <strong>'+done.length+'/'+matched.length+'</strong></span><span>完成点数 <strong>'+done.reduce((n,t)=>n+t.estimate,0)+'</strong></span><span>平均周期 <strong>'+avg+'</strong></span><span>未读提及 <strong>'+inbox.length+'</strong></span></div>'+
    '<div class="board-columns">'+Object.entries(states).map(([key,label])=>'<section><h3>'+label+' <small>'+matched.filter(t=>t.status===key).length+'</small></h3>'+matched.filter(t=>t.status===key).map(card).join('')+'</section>').join('')+'</div>'+
    (s.affected&&!matched.length?'<p>当前筛选下没有需要核对基线的工作项。</p>':'')+
    (selected?'<section class="board-detail"><h3>'+esc(selected.title||'添加工作项')+'</h3>'+fields+handoff+
      (selected.id?'<p>验收标准</p><ul>'+(selected.acceptance||[]).map(s=>'<li>'+esc(s)+'</li>').join('')+'</ul>'+
      '<ul>'+activity.filter(e=>e.task===selected.id&&e.text).slice(0,20).map(e=>'<li>'+esc(e.actor)+' · '+esc(e.text)+'</li>').join('')+'</ul>'+
      (!data.project.archived?'<form data-board-comment><input name="comment" maxlength="2000" placeholder="写评论，可用 @GitHub账号"><button class="btn">评论</button></form>':''):'')+'</section>':'')+
    '<details '+(s.planOpen?'open':'')+' data-roadmap><summary>迭代、里程碑与发布计划</summary>'+roadmap(plans,tasks,s,canPlan)+
    '<h4>工作项分组</h4>'+Object.entries(kinds).map(([kind,label])=>'<h5>'+label+'</h5><ul>'+grouped(kind)+'</ul>').join('')+'</details>'+
    '<details><summary>'+(s.sprint?'迭代燃尽与完成点数':'项目剩余点数')+'</summary>'+historyChart(s.sprint?(board.history||[]).filter(h=>Object.hasOwn(h.sprint||{},s.sprint)).map(h=>({day:h.day,...h.sprint[s.sprint]})):(board.history||[]))+'</details>'+
    '<details><summary>迭代交付速度</summary>'+sprintVelocityHTML(plans)+'</details>'+
    '<details><summary>项目动态与收件箱</summary>'+(inbox.length?'<ul>'+inbox.slice(0,20).map(e=>'<li><button type="button" class="btn btn--text" data-task="'+esc(e.task)+'">'+esc(e.task)+' · '+esc(e.text||e.title)+'</button></li>').join('')+'</ul><button class="btn" data-board-read>标记为已读</button>':'')+
    '<ul>'+activity.slice(0,30).map(e=>'<li>'+esc(e.actor)+' · '+esc(e.task)+' · '+esc(e.text||states[e.status]||e.status)+' <small>'+esc(e.at?.slice(0,16).replace('T',' '))+'</small></li>').join('')+'</ul></details></section>';
}
function roadmap(plans,tasks,s,canEdit){
  const row=plans.find(p=>JSON.stringify([p.kind,p.name])===s.planKey);
  return '<ul class="board-roadmap">'+plans.slice().sort((a,b)=>(a.target||'9999').localeCompare(b.target||'9999')||a.name.localeCompare(b.name)).map(p=>{
    const related=tasks.filter(t=>t[p.kind]===p.name),done=related.filter(t=>t.status==='done').length;
    return '<li><strong>'+esc(kinds[p.kind])+' · '+esc(p.name)+'</strong> <span>'+esc(planStatus[p.status])+' · '+esc(p.target||'未设日期')+
      ' · '+done+'/'+related.length+' 项完成</span>'+(p.status==='done'&&done<related.length?'<p role="status">存在未完成的工作项，请复核计划。</p>':'')+
      (p.status==='done'&&p.completion?'<p>完成时记录 '+Number(p.completion.items)+' 项 · '+Number(p.completion.points)+' 点</p>':'')+
      (p.summary?'<p>'+esc(p.summary)+'</p>':'')+(canEdit?'<button class="btn btn--text" data-plan-edit="'+esc(JSON.stringify([p.kind,p.name]))+'">编辑</button>':'')+'</li>';
  }).join('')+'</ul>'+
    (canEdit?'<form class="board-editor" data-plan-save><label>类型<select name="kind" '+(row?'disabled':'')+'>'+Object.entries(kinds).map(([k,n])=>'<option value="'+k+'" '+(row?.kind===k?'selected':'')+'>'+n+'</option>').join('')+'</select></label>'+
    '<label>名称<input name="name" maxlength="80" required value="'+esc(row?.name||'')+'" '+(row?'readonly':'')+'></label>'+
    '<label>开始<input name="start" type="date" value="'+esc(row?.start||'')+'"></label><label>目标日期<input name="target" type="date" value="'+esc(row?.target||'')+'"></label>'+
    '<label>状态<select name="status">'+Object.entries(planStatus).map(([k,n])=>'<option value="'+k+'" '+(row?.status===k?'selected':'')+'>'+n+'</option>').join('')+'</select></label>'+
    '<label class="board-wide">目标或发布说明<textarea name="summary" maxlength="4000">'+esc(row?.summary||'')+'</textarea></label><button class="btn">'+(row?'保存计划':'创建计划')+'</button>'+
    (row?'<button type="button" class="btn" data-plan-edit="">取消编辑</button>':'')+'</form>':'');
}
function sprintVelocityHTML(plans){
  const done=plans.filter(plan=>plan.kind==='sprint'&&plan.status==='done');
  const dated=done.filter(plan=>plan.completedAt&&Number.isSafeInteger(plan.completion?.points)&&plan.completion.points>=0&&
    Number.isSafeInteger(plan.completion?.items)&&plan.completion.items>0).sort((a,b)=>b.completedAt.localeCompare(a.completedAt));
  const recent=dated.slice(0,6);
  if(!recent.length)return '<p>完成一次迭代后会显示当时交付的工作项和点数。</p>';
  const average=recent.reduce((points,plan)=>points+plan.completion.points,0)/recent.length;
  const max=Math.max(1,...recent.map(plan=>plan.completion.points));
  return '<p>最近 '+recent.length+' 次迭代平均 '+average.toFixed(1)+' 点。以负责人将迭代标为完成时的记录为准。</p>'+
    (done.length>dated.length?'<p>'+Number(done.length-dated.length)+' 次旧迭代缺少完成时的点数，未计入。</p>':'')+
    '<ol class="board-history">'+recent.map(plan=>'<li><span>'+esc(plan.name)+'</span><progress aria-label="迭代完成点数" max="'+max+'" value="'+
      plan.completion.points+'"></progress><span>'+plan.completion.points+' 点 · '+plan.completion.items+' 项 · <time>'+
      esc(plan.completedAt.slice(0,10))+'</time></span></li>').join('')+'</ol>';
}
function historyChart(rows){
  const recent=rows.slice(-20);
  if(!recent.length)return '<p>保存工作项后会显示进度历史。</p>';
  const max=Math.max(1,...recent.map(h=>Number(h.left)||0));
  return '<ol class="board-history">'+recent.map(h=>'<li><time>'+esc(h.day)+'</time><progress aria-label="剩余点数" max="'+max+'" value="'+(Number(h.left)||0)+'"></progress><span>'+Number(h.left)+' 点 · 已完成 '+Number(h.done)+'/'+Number(h.total)+(h.points!=null?' · '+Number(h.points)+' 点':'')+'</span></li>').join('')+'</ol>';
}
export function bindBoard(root,data,s,{paint,save,error,signal,initialDeliveryJobs}){
  bindIssueImport(root,data,s,{paint,save,signal});
  let initial=Array.isArray(initialDeliveryJobs)&&initialDeliveryJobs.length<20
    ?initialDeliveryJobs.filter(row=>row.taskId===s.selected):null;
  bindDeliveryJobs(root,data.project.id,data.access,{
    task:s.selected,refresh:save,signal,
    readInitial:()=>{const rows=initial;initial=null;return rows;},
  });
  const write=async body=>{
    try{await save(await api('/api/v2/project/board',{method:'PATCH',body:{project:data.project.id,expectedRev:data.delivery?.versions.tasks.rev||0,expectedBoardRev:data.board?.rev||0,...body}}));}
    catch(e){error(e.message);}
  };
  root.querySelectorAll('[data-task]').forEach(b=>b.onclick=()=>{s.selected=b.dataset.task;paint();});
  root.querySelector('[data-board-filter]').onsubmit=e=>{e.preventDefault();Object.assign(s,Object.fromEntries(new FormData(e.target)));paint();};
  root.querySelector('[data-board-save]')?.addEventListener('submit',e=>{
    e.preventDefault();const row=Object.fromEntries(new FormData(e.target));
    row.estimate=Number(row.estimate);row.acceptance=row.acceptance.split('\n').map(s=>s.trim()).filter(Boolean);
    row.dependsOn=row.dependsOn.split(',').map(s=>s.trim()).filter(Boolean);
    if(s.selected!=='new')row.id=s.selected;
    void write({items:[row]});
  });
  root.querySelector('[data-board-comment]')?.addEventListener('submit',e=>{e.preventDefault();void write({task:s.selected,comment:e.target.comment.value});});
  root.querySelector('[data-board-read]')?.addEventListener('click',()=>void write({read:true}));
  root.querySelector('[data-board-backlog]').onclick=()=>{s.backlog=!s.backlog;if(s.backlog)s.sprint='';paint();};
  root.querySelector('[data-board-affected]')?.addEventListener('click',()=>{s.affected=!s.affected;paint();});
  root.querySelector('[data-board-export]').onclick=()=>downloadText('weft-work-items.json',JSON.stringify({workItems:data.framework.tasks.map(({aiRun,issue,pull,createdAt,startedAt,completedAt,...t})=>t)},null,2),'application/json');
  root.querySelector('[data-board-csv]').onclick=()=>downloadText('weft-work-items.csv',exportWorkItemsCSV(data.framework.tasks),'text/csv');
  root.querySelector('[data-board-template]')?.addEventListener('click',()=>downloadText('weft-import-template.csv',
    exportWorkItemsCSV([{title:'示例工作项',module:data.framework.modules[0]?.id,type:'Task',status:'todo',priority:'P1',estimate:3,
      acceptance:['描述可以验证的结果']}]),'text/csv'));
  const file=root.querySelector('[data-board-file]');
  root.querySelector('[data-board-import]')?.addEventListener('click',()=>file.click());
  file?.addEventListener('change',async()=>{
    try{
      const selected=file.files[0];
      if(!selected)return;
      if(selected.size>512000)throw new Error('导入文件太大，请拆分后再导入');
      const contents=await selected.text();
      const parsed=/\.csv$/i.test(selected.name)?importWorkItemsCSV(contents,data.framework.modules):JSON.parse(contents);
      if(!Array.isArray(parsed?.workItems))throw new Error('导入文件缺少工作项');
      if(!window.confirm('将新增 '+parsed.workItems.length+' 个工作项。已有编号冲突时会取消整次导入。继续吗？'))return;
      await write({import:parsed});
    }catch(e){error(e instanceof SyntaxError?'导入文件不是有效的 JSON':e.message);}
    finally{file.value='';}
  });
  const delivery='/api/v2/project/task-delivery';
  root.querySelector('[data-handoff]')?.addEventListener('click',async()=>{
    try{const q=new URLSearchParams({project:data.project.id,task:s.selected});const res=await api(delivery+'?'+q);downloadText(s.selected+'-开发说明.md',res.markdown,'text/markdown');}
    catch(e){error(e.message);}
  });
  const evidence=root.querySelector('[data-task-evidence]');
  evidence?.addEventListener('toggle',async()=>{
    if(!evidence.open||evidence.dataset.loaded)return;
    const result=evidence.querySelector('[data-evidence-result]');
    result.textContent='正在读取当前工作项的证据…';
    evidence.dataset.loaded='1';
    try{
      const q=new URLSearchParams({project:data.project.id,task:s.selected,view:'evidence'});
      const e=await api(delivery+'?'+q);
      if(!evidence.isConnected)return;
      const checks={passed:'通过',failed:'失败',not_run:'未运行'};
      result.innerHTML=(e.baseline?.revs?'<p>原交付基线 · '+Object.entries(e.baseline.revs).map(([key,rev])=>designNames([key])+' v'+Number(rev)).join(' · ')+
        (e.baseline.current?' · 与当前基线一致':e.baseline.state==='foreign'?' · 原仓库记录':' · 与当前基线不同')+'</p>':'<p>这条 PR 尚无基线记录。</p>')+
        (e.pull?.mergeCommit?'<p>合并提交 <code>'+esc(e.pull.mergeCommit.slice(0,12))+'</code></p>':'')+
        '<h5>Weft 隔离检查</h5>'+(e.checks.length?'<ul>'+e.checks.map(c=>'<li>'+esc(checks[c.status]||c.status)+' · '+
          (c.current?'当前 PR 提交':c.commit?'提交 '+esc(c.commit.slice(0,12)):'候选改动')+'</li>').join('')+'</ul>':'<p>暂无 Weft 检查记录。</p>')+
        '<h5>当前 PR 审核</h5>'+(e.reviews.length?'<ul>'+e.reviews.map(r=>'<li>AI '+esc(({pass:'通过',warn:'待核对',fail:'未通过'})[r.verdict]||r.verdict)+
          ' · '+(r.status==='merged'?'已合并':r.freshness!=='current'?esc(reviewWarnings[r.freshness]||'需重新审核'):r.human?'负责人已批准':'负责人尚未批准')+'</li>').join('')+'</ul>':'<p>暂无匹配当前 PR 提交的审核记录。</p>');
    }catch(e){result.textContent=e.message;delete evidence.dataset.loaded;}
  });
  root.querySelector('[data-bind-pull]')?.addEventListener('submit',async e=>{
    e.preventDefault();
    try{await save(await api(delivery,{method:'POST',body:{project:data.project.id,task:s.selected,pr:Number(e.target.pr.value)}}));}
    catch(e){error(e.message);}
  });
  root.querySelectorAll('[data-board-rank]').forEach(b=>b.onclick=()=>write({rank:{task:s.selected,before:b.dataset.boardRank}}));
  root.querySelector('[data-board-remove]')?.addEventListener('click',()=>{if(window.confirm('移除此工作项？'))void write({remove:s.selected});});
  root.querySelector('[data-roadmap]').ontoggle=e=>{s.planOpen=e.target.open;};
  root.querySelectorAll('[data-plan-edit]').forEach(b=>b.onclick=()=>{s.planKey=b.dataset.planEdit;s.planOpen=true;paint();});
  root.querySelector('[data-plan-save]')?.addEventListener('submit',e=>{
    e.preventDefault();const plan=Object.fromEntries(new FormData(e.target));plan.kind=e.target.kind.value;
    s.planOpen=true;void write({plan});
  });
}
