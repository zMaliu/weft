import {api,esc,downloadText} from './lib.js';
const states={todo:'待办',doing:'进行中',blocked:'阻塞',done:'完成'};
const types=['Epic','Story','Task','Bug'];
const options=(values,sel)=>values.map(value=>'<option '+(sel===value?'selected':'')+'>'+esc(value)+'</option>').join('');
export function boardHTML(data,s){
  const tasks=data.framework.tasks,board=data.board||{activity:[]};
  const member=data.access.login||'本地用户',owner=data.access.role==='owner';
  const activity=(board.activity||[]).slice().reverse();
  const inbox=activity.filter(e=>e.mentions?.includes(member)&&e.at>(board.read?.[member]||''));
  const matched=tasks.filter(t=>(!s.sprint||t.sprint===s.sprint)&&(!s.milestone||t.milestone===s.milestone)&&(!s.release||t.release===s.release)&&
    (!s.search||[t.id,t.title,t.assignee,t.type,t.release,t.note,...(t.acceptance||[])].some(k=>String(k||'').toLowerCase().includes(s.search.toLowerCase()))));
  const canEdit=t=>!data.project.archived&&(owner||data.access.editTasks?.includes(t.module));
  const selected=tasks.find(t=>t.id===s.selected)||(s.selected==='new'?{title:'',module:data.framework.modules[0]?.id,type:'Task',status:'todo',priority:'P1'}:null);
  const f=(title,key)=>'<label>'+title+'<input name="'+key+'" value="'+esc(selected?.[key]||'')+'"></label>';
  const fields=selected&&canEdit(selected)?'<form class="board-editor" data-board-save><h3>'+esc(selected.id||'新工作项')+'</h3>'+
    f('标题','title')+'<label>类型<select name="type">'+options(types,selected.type||'Task')+'</select></label>'+
    '<label>状态<select name="status">'+Object.entries(states).map(([k,v])=>'<option value="'+k+'" '+(selected.status===k?'selected':'')+'>'+v+'</option>').join('')+'</select></label>'+
    '<label>优先级<select name="priority">'+options(['P0','P1','P2'],selected.priority||'P1')+'</select></label>'+
    '<label>点数<select name="estimate">'+options(['1','2','3','5','8'],String(selected.estimate||3))+'</select></label>'+
    (owner?'<label>模块<select name="module">'+data.framework.modules.map(m=>'<option value="'+esc(m.id)+'" '+(selected.module===m.id?'selected':'')+'>'+esc(m.name)+'</option>').join('')+'</select></label>'+
      '<label>负责人<select name="assignee">'+options([...new Set(['','AI',data.team.ownerLogin||data.team.owner||'',...(data.team.members||[]).map(m=>m.login||m.name),selected.assignee||''])],selected.assignee||'')+'</select></label>':'')+
    f('迭代','sprint')+f('里程碑','milestone')+f('发布','release')+f('截止日期 YYYY-MM-DD','due')+f('父工作项编号','parent')+
    '<label>依赖编号（逗号分隔）<input name="dependsOn" value="'+esc((selected.dependsOn||[]).join(', '))+'"></label>'+
    f('阻塞原因','blocker')+f('开发分支','branch')+
    '<label class="board-wide">验收标准（每行一条）<textarea name="acceptance">'+esc((selected.acceptance||[]).join('\n'))+'</textarea></label>'+
    '<button class="btn btn--primary">保存工作项</button></form>':'';
  const done=matched.filter(t=>t.status==='done');
  const durations=done.filter(t=>t.startedAt&&t.completedAt).map(t=>Math.max(0,(Date.parse(t.completedAt)-Date.parse(t.startedAt))/86400000));
  const avg=durations.length?(durations.reduce((a,b)=>a+b,0)/durations.length).toFixed(1)+' 天':'暂无数据';
  const grouped=key=>[...new Set(tasks.map(t=>t[key]).filter(Boolean))].map(v=>{
    const items=tasks.filter(t=>t[key]===v);
    return '<li>'+esc(v)+' <progress max="'+items.length+'" value="'+items.filter(t=>t.status==='done').length+'"></progress> '+items.filter(t=>t.status==='done').length+'/'+items.length+'</li>';
  }).join('')||'<li>未安排</li>';
  const card=t=>'<button class="board-card" data-task="'+esc(t.id)+'"><small>'+esc(t.type||'Task')+' · '+esc(t.priority)+' · '+esc(t.id)+'</small><strong>'+esc(t.title)+'</strong><span>'+esc(t.assignee||'未分配')+(t.dependsOn?.length?' · '+t.dependsOn.length+' 项依赖':'')+'</span></button>';
  return '<section class="board"><header><div><span class="eyebrow">项目协作</span><h2>工作项与交付计划</h2></div><button class="btn" data-board-export>导出 JSON</button>'+
    (owner?'<button class="btn btn--primary" data-task="new" '+(data.project.archived?'disabled':'')+'>新建工作项</button>':'')+'</header>'+
    '<form data-board-filter><input name="search" value="'+esc(s.search||'')+'" placeholder="搜索标题、编号或负责人"><select name="sprint" aria-label="迭代"><option value="">所有迭代</option>'+options([...new Set(tasks.map(t=>t.sprint).filter(Boolean))],s.sprint)+'</select>'+
    '<select name="milestone" aria-label="里程碑"><option value="">所有里程碑</option>'+options([...new Set(tasks.map(t=>t.milestone).filter(Boolean))],s.milestone)+'</select>'+
    '<select name="release" aria-label="发布"><option value="">所有发布</option>'+options([...new Set(tasks.map(t=>t.release).filter(Boolean))],s.release)+'</select><button class="btn">筛选</button></form>'+
    '<div class="board-metrics"><span>已完成 <strong>'+done.length+'/'+matched.length+'</strong></span><span>完成点数 <strong>'+done.reduce((n,t)=>n+t.estimate,0)+'</strong></span><span>平均周期 <strong>'+avg+'</strong></span><span>未读提及 <strong>'+inbox.length+'</strong></span></div>'+
    '<div class="board-columns">'+Object.entries(states).map(([key,label])=>'<section><h3>'+label+' <small>'+matched.filter(t=>t.status===key).length+'</small></h3>'+matched.filter(t=>t.status===key).map(card).join('')+'</section>').join('')+'</div>'+
    (selected?'<section class="board-detail"><h3>'+esc(selected.title||'添加工作项')+'</h3>'+fields+
      (selected.id?'<p>验收标准</p><ul>'+(selected.acceptance||[]).map(s=>'<li>'+esc(s)+'</li>').join('')+'</ul>'+
      '<ul>'+activity.filter(e=>e.task===selected.id&&e.text).slice(0,20).map(e=>'<li>'+esc(e.actor)+' · '+esc(e.text)+'</li>').join('')+'</ul>'+
      (!data.project.archived?'<form data-board-comment><input name="comment" maxlength="2000" placeholder="写评论，可用 @GitHub账号"><button class="btn">评论</button></form>':''):'')+'</section>':'')+
    '<details><summary>迭代、里程碑与发布计划</summary><h4>迭代</h4><ul>'+grouped('sprint')+'</ul><h4>里程碑</h4><ul>'+grouped('milestone')+'</ul><h4>发布</h4><ul>'+grouped('release')+'</ul></details>'+
    '<details><summary>历史剩余点数</summary>'+historyChart(board.history||[])+'</details>'+
    '<details><summary>项目动态与收件箱</summary>'+(inbox.length?'<ul>'+inbox.slice(0,20).map(e=>'<li><button type="button" class="btn btn--text" data-task="'+esc(e.task)+'">'+esc(e.task)+' · '+esc(e.text||e.title)+'</button></li>').join('')+'</ul><button class="btn" data-board-read>标记为已读</button>':'')+
    '<ul>'+activity.slice(0,30).map(e=>'<li>'+esc(e.actor)+' · '+esc(e.task)+' · '+esc(e.text||states[e.status]||e.status)+' <small>'+esc(e.at?.slice(0,16).replace('T',' '))+'</small></li>').join('')+'</ul></details></section>';
}
function historyChart(rows){
  const recent=rows.slice(-20);
  if(!recent.length)return '<p>保存工作项后会显示进度历史。</p>';
  const max=Math.max(1,...recent.map(h=>Number(h.left)||0));
  return '<ol class="board-history">'+recent.map(h=>'<li><time>'+esc(h.day)+'</time><progress aria-label="剩余点数" max="'+max+'" value="'+(Number(h.left)||0)+'"></progress><span>'+Number(h.left)+' 点 · 已完成 '+Number(h.done)+'/'+Number(h.total)+'</span></li>').join('')+'</ol>';
}
export function bindBoard(root,data,s,{paint,save,error}){
  const write=async body=>{
    try{await save(await api('/api/v2/project/board',{method:'PATCH',body:{project:data.project.id,expectedRev:data.delivery?.versions.tasks.rev||0,...body}}));}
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
  root.querySelector('[data-board-export]').onclick=()=>downloadText('weft-work-items.json',JSON.stringify({workItems:data.framework.tasks.map(({aiRun,issue,...t})=>t)},null,2),'application/json');
}
