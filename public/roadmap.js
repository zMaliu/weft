import {esc} from './lib.js';

const DAY=86400000;
const dateValue=day=>/^\d{4}-\d{2}-\d{2}$/.test(day||'')?Date.parse(day+'T00:00:00Z'):NaN;
const slug=p=>'/p/'+encodeURIComponent(p.project.id)+'?'+new URLSearchParams({view:'board',plan:JSON.stringify([p.kind,p.name])});
const status={planned:'待开始',active:'进行中',done:'已完成'};

export function roadmapHTML(plans,utcDay,offset=0) {
  const anchor=dateValue(utcDay);
  const current=new Date(anchor);
  if(!Number.isFinite(anchor))return '';
  const year=current.getUTCFullYear(),month=current.getUTCMonth()+offset*3;
  const months=[0,1,2,3].map(n=>Date.UTC(year,month+n,1));
  const first=months[0],last=months[3],length=(last-first)/DAY;
  const axis=months.slice(0,3).map((start,i)=>'<span style="width:'+((months[i+1]-start)/DAY/length*100)+'%">'+
    new Date(start).getUTCFullYear()+'/'+(new Date(start).getUTCMonth()+1)+'</span>').join('');
  const records=plans.map(p=>({p,start:dateValue(p.start),target:dateValue(p.target)}));
  const interval=records.filter(({start,target})=>{
    const a=Number.isFinite(start)?start:target,b=Number.isFinite(target)?target:start;
    return Number.isFinite(a)&&a<last&&b>=first;
  }).sort((a,b)=>(a.start||a.target)-(b.start||b.target)||a.p.name.localeCompare(b.p.name));
  const undated=records.filter(({start,target})=>!Number.isFinite(start)&&!Number.isFinite(target));
  const now=anchor>=first&&anchor<last?'<i class="roadmap-today" style="left:'+((anchor-first)/DAY/length*100)+'%" aria-hidden="true"></i>':'';
  const link=p=>'<a href="#'+esc(slug(p))+'">'+esc(p.name)+'</a><small>'+esc(p.project.name)+' · '+esc(p.label)+'</small>';
  const rows=interval.map(({p,start,target})=>{
    const a=Math.max(first,Number.isFinite(start)?start:target);
    const b=Math.min(last,Number.isFinite(target)?target+DAY:start+DAY);
    const left=(a-first)/DAY/length*100,width=Math.max(1,(b-a)/DAY/length*100);
    const time=[p.start,p.target].filter(Boolean).join(' 至 ');
    const details=time+' · '+(p.overdue?'逾期':status[p.status]||'')+' · '+Number(p.done||0)+'/'+Number(p.total||0)+' 项完成';
    const tone=p.overdue?'late':p.status==='done'?'done':'active';
    return '<li class="roadmap-row"><div>'+link(p)+'</div><div class="roadmap-date"><span>'+esc(details)+'</span>'+
      '<div class="roadmap-track" aria-hidden="true">'+now+'<b class="roadmap-bar '+tone+'" style="left:'+left+'%;width:'+width+'%"></b></div></div></li>';
  }).join('');
  return '<section class="roadmap"><header><div><h2>交付路线图</h2><p>按日期查看迭代、里程碑和发布，选择计划可打开对应看板。</p></div>'+
    '<div class="roadmap-actions"><button type="button" class="btn" data-roadmap-offset="-1" aria-label="前 3 个月">‹</button>'+
    '<button type="button" class="btn" data-roadmap-offset="0">本月起</button><button type="button" class="btn" data-roadmap-offset="1" aria-label="后 3 个月">›</button></div></header>'+
    '<div class="roadmap-row roadmap-axis"><span>计划和项目</span><div>'+axis+'</div></div>'+
    (rows?'<ul class="roadmap-rows">'+rows+'</ul>':'<p class="collab-empty">这三个月暂无排期，可以切换时间范围或回到交付计划查看全部。</p>')+
    (undated.length?'<details><summary>未排期 '+undated.length+' 项</summary><ul class="roadmap-rows">'+undated.map(({p})=>'<li>'+link(p)+'</li>').join('')+'</ul></details>':'')+
    '</section>';
}
