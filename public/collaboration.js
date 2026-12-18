import {api,esc,fmtWhen,stepMeta,skeleton} from './lib.js';
import {roadmapHTML} from './roadmap.js';

const statuses={todo:'待办',doing:'进行中',blocked:'阻塞',done:'完成',planned:'待开始',active:'进行中'};
const baseline={confirmed:'基线已确认',stale:'基线待重新确认',pending:'尚未确认基线'};
const href=(project,params={})=>'#/p/'+encodeURIComponent(project.id)+(Object.keys(params).length?'?'+new URLSearchParams(params):'');
const views={work:'待办',plans:'交付计划',roadmap:'路线图',mentions:'收件箱',projects:'项目进度'};
const agentStatus={waiting_user:'有问题待回答',waiting_approval:'有操作待批准',paused_budget:'预算暂停',interrupted:'可继续中断的运行'};
const n=value=>Number(value)||0;
const empty=message=>'<p class="collab-empty">'+message+'</p>';
const card=(link,title,project,details,badge='')=>'<div class="collab-row-main"><a href="'+esc(link)+'">'+esc(title)+'</a>'+
  '<p>'+esc(project)+' · '+esc(details)+'</p></div>'+badge;

export function collaborationHTML(data,view,filter='',offset=0){
  const {totals,counts,personal}=data;
  const keys=Object.keys(views);
  const selected=keys.includes(view)?view:'work';
  const all=data[selected==='roadmap'?'plans':selected];
  const rows=all.filter(row=>(!filter||(row.project?.id||row.id)===filter));
  const attention=(data.agent||[]).filter(row=>!filter||row.project.id===filter);
  const report=[
    ['项目',totals.projects],['未完成工作项',totals.open],['阻塞',totals.blocked],['逾期',totals.overdue],['开放 PR',totals.review],
  ];
  const summary=report.map(([title,value])=>'<div><dt>'+title+'</dt><dd>'+n(value)+'</dd></div>').join('');
  const badge=(text,warn=false)=>'<span class="collab-badge'+(warn?' is-warn':'')+'">'+esc(text)+'</span>';
  const lists={
    work:()=>rows.map(t=>'<li>'+card(href(t.project,{view:'board',task:t.id}),t.title,t.project.name,
      [t.id,t.assignee||'未分配',t.due&&'截止 '+t.due,t.dependencies>0&&t.dependencies+' 项前置未完成'].filter(Boolean).join(' · '),
      badge(statuses[t.status],t.status==='blocked')+(t.blocker?'<p class="collab-note">'+esc(t.blocker)+'</p>':''))+'</li>').join(''),
    plans:()=>rows.map(p=>'<li>'+card(href(p.project,{view:'board',plan:JSON.stringify([p.kind,p.name])}),p.name,p.project.name,
      p.label+' · '+(p.start?p.start+' 至 ':'')+(p.target||'未定日期')+' · '+n(p.done)+'/'+n(p.total)+' 项完成',
      badge(p.overdue?'已逾期':statuses[p.status],p.overdue))+'</li>').join(''),
    mentions:()=>rows.map(m=>'<li>'+card(href(m.project,m.task?{view:'board',task:m.task}:{view:'board'}),m.title||'项目更新',m.project.name,
      m.actor+' · '+fmtWhen(m.at),m.unread?badge('未读'):'')+
      '<p class="collab-note">'+esc(m.text)+'</p>'+(m.unread?'<button class="btn btn--text" data-mention="'+esc(m.id)+'" data-project="'+esc(m.project.id)+'" aria-label="将此项目截至这条的提醒标为已读">读到此处</button>':'')+'</li>').join(''),
    projects:()=>rows.map(p=>'<li>'+card(href(p),p.name,stepMeta(p.step).label,
      baseline[p.baseline]+' · '+n(p.blocked)+' 项阻塞 · '+n(p.review)+' 个开放 PR',
      '<div class="collab-progress"><progress aria-label="已完成工作项" max="'+Math.max(n(p.total),1)+'" value="'+n(p.done)+'"></progress><span>'+n(p.done)+'/'+n(p.total)+'</span></div>')+'</li>').join(''),
  };
  return '<section class="view collab-view"><header class="collab-header"><div class="eyebrow">工作台</div><h1>协作总览</h1>'+
    '<p>查找要推进的任务、关键交付日期和需要回复的提醒。</p></header><dl class="collab-stats">'+summary+'</dl>'+
    '<section class="collab-panel"><nav aria-label="协作总览视图" class="work-views">'+keys.map(key=>{
      const label=key==='work'?(personal?'我的待办':'团队待办'):views[key];
      return '<button type="button" data-collab-view="'+key+'" aria-pressed="'+(key===selected)+'">'+label+
        (key==='mentions'&&(totals.unread||totals.agent)?' <span class="work-view-count">'+(n(totals.unread)+n(totals.agent))+'</span>':'')+'</button>';
    }).join('')+'</nav><label class="collab-filter">项目 <select data-collab-project><option value="">所有可见项目</option>'+
    data.projects.map(p=>'<option value="'+esc(p.id)+'"'+(p.id===filter?' selected':'')+'>'+esc(p.name)+'</option>').join('')+'</select></label>'+
    '<div data-collab-error role="alert"></div>'+
    (selected==='mentions'&&attention.length?'<h3>智能体等待处理</h3><ul class="collab-list">'+attention.map(row=>'<li>'+
      card(href(row.project),agentStatus[row.status]||'待处理',row.project.name,fmtWhen(row.at))+'</li>').join('')+'</ul><h3>消息与分工</h3>':'')+
    (selected==='roadmap'?roadmapHTML(rows,data.day,offset):rows.length?'<ul class="collab-list">'+lists[selected]()+'</ul>':empty({work:'暂无未完成的待办。',plans:'还没有交付计划。可在项目看板中添加。',mentions:personal?'还没有分工或提及提醒。':'启用成员账号后，这里会显示分工和提及提醒。',projects:'还没有可见项目。'}[selected]))+
    (counts[selected==='roadmap'?'plans':selected]>all.length?'<p class="collab-empty">仅显示前 '+all.length+' 条。可进入项目查看全部记录。</p>':'')+'</section></section>';
}

export async function mountCollaboration(root,ctx){
  const path='/api/v2/workspace/collaboration';
  root.innerHTML='<div class="view-loading">'+skeleton(3)+'</div>';
  let view=ctx.params.get('view')||'work',filter='',data,offset=0;
  const error=message=>{const target=root.querySelector('[data-collab-error]');if(target)target.textContent=message;};
  function paint(){
    if(ctx.signal.aborted)return;
    root.innerHTML=collaborationHTML(data,view,filter,offset);
    root.querySelectorAll('[data-roadmap-offset]').forEach(button=>button.onclick=()=>{
      const shift=Number(button.dataset.roadmapOffset);
      offset=shift?Math.max(-40,Math.min(40,offset+shift)):0;
      paint();
      root.querySelector('[data-roadmap-offset="'+shift+'"]')?.focus();
    });
    root.querySelectorAll('[data-collab-view]').forEach(button=>button.onclick=()=>{
      view=button.dataset.collabView;
      history.replaceState(null,'','#/collaboration?view='+view);
      paint();root.querySelector('[aria-pressed="true"]')?.focus();
    });
    root.querySelector('[data-collab-project]').onchange=async e=>{
      const select=e.target,next=select.value;
      select.disabled=true;
      try{await load(next);root.querySelector('[data-collab-project]')?.focus();}
      catch(e){select.disabled=false;select.value=filter;error(e.message);}
    };
    root.querySelectorAll('[data-mention]').forEach(button=>button.onclick=async()=>{
      const {project,mention:event}=button.dataset;
      button.disabled=true;
      try{await api(path+'/read',{method:'POST',body:{project,event},signal:ctx.signal});await load();root.querySelector('[aria-pressed="true"]')?.focus();}
      catch(e){button.disabled=false;error(e.message);}
    });
  }
  let request=0;
  const load=async(next=filter)=>{
    const sequence=++request;
    const result=await api(path+(next?'?'+new URLSearchParams({project:next}):''),{signal:ctx.signal});
    if(sequence!==request)return;
    data=result;filter=next;paint();
  };
  await load();
}
