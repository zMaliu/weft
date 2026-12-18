import {safeText} from './redact.mjs';

const limit=100;
const short=value=>safeText(value,250);
const category={sprint:'迭代',milestone:'里程碑',release:'发布'};
const statusOrder={blocked:0,doing:1,todo:2};

function assignedTo(task,doc,access) {
  if(!access.login)return true;
  const login=access.login.toLowerCase(),assigned=task.assignee?.trim();
  if(!assigned)return false;
  if(assigned.toLowerCase()===login)return true;
  const people=doc.team.members.filter(m=>m.name===assigned);
  return people.length===1&&people[0].login.toLowerCase()===login;
}

export function collaborationOverview(entries,day=new Date().toISOString().slice(0,10),projectFilter='') {
  const projects=[],work=[],plans=[],mentions=[],agent=[];
  let open=0,done=0,blocked=0,overdue=0,review=0;
  for(const {doc,access,attention} of entries){
    const {project,framework,board={}}=doc;
    const key=access.login?.toLowerCase()||'本地用户';
    const item={id:project.id,name:short(project.name)};
    if(attention)agent.push({project:item,...attention});
    const tasks=framework.tasks;
    const byId=new Map(tasks.map(t=>[t.id,t]));
    const active=tasks.filter(t=>t.status!=='done');
    const late=active.filter(t=>t.due&&t.due<day).length;
    const stuck=active.filter(t=>t.status==='blocked').length;
    const reviewCount=(doc.github?.pulls||[]).filter(pr=>pr.state==='open').length;
    const deliverable=Boolean(doc.delivery?.baseline);
    open+=active.length;done+=tasks.length-active.length;blocked+=stuck;overdue+=late;review+=reviewCount;
    projects.push({...item,step:project.step,total:tasks.length,done:tasks.length-active.length,blocked:stuck,overdue:late,
      review:reviewCount,baseline:deliverable?'confirmed':doc.delivery?.stale?'stale':'pending'});
    for(const t of active){
      if(!assignedTo(t,doc,access))continue;
      work.push({project:item,id:t.id,title:short(t.title),status:t.status,assignee:short(t.assignee),priority:t.priority,
        due:t.due||'',blocker:short(t.blocker),dependencies:(t.dependsOn||[]).filter(id=>byId.get(id)?.status!=='done').length});
    }
    for(const p of board.plans||[]){
      const related=tasks.filter(t=>t[p.kind]===p.name);
      const complete=related.filter(t=>t.status==='done').length;
      plans.push({project:item,kind:p.kind,label:category[p.kind],name:short(p.name),start:p.start||'',target:p.target||'',
        status:p.status,total:related.length,done:complete,overdue:Boolean(p.target&&p.target<day&&p.status!=='done')});
    }
    const read=board.read?.[key]||'';
    for(const e of board.activity||[]){
      if(!e.mentions?.includes(key)||!e.id)continue;
      mentions.push({id:e.id,project:item,at:e.at,task:byId.get(e.task)?.id||'',actor:short(e.actor),
        title:short(byId.get(e.task)?.title||e.task),text:short(e.text||'分配了工作项'),unread:e.at>read});
    }
  }
  const dateOrder=(a,b)=>(a||'9999').localeCompare(b||'9999');
  work.sort((a,b)=>statusOrder[a.status]-statusOrder[b.status]||dateOrder(a.due,b.due)||a.priority.localeCompare(b.priority));
  plans.sort((a,b)=>Number(a.status==='done')-Number(b.status==='done')||dateOrder(a.target,b.target)||a.name.localeCompare(b.name));
  mentions.sort((a,b)=>Number(b.unread)-Number(a.unread)||b.at.localeCompare(a.at)||b.id.localeCompare(a.id));
  agent.sort((a,b)=>String(b.at).localeCompare(String(a.at)));
  const narrow=rows=>projectFilter?rows.filter(row=>row.project.id===projectFilter):rows;
  const rows={work:narrow(work),plans:narrow(plans),mentions:narrow(mentions),agent:narrow(agent)};
  return {day,totals:{projects:projects.length,open,done,blocked,overdue,review,agent:agent.length,unread:mentions.filter(m=>m.unread).length},
    projects,...Object.fromEntries(Object.entries(rows).map(([key,list])=>[key,list.slice(0,limit)])),
    counts:Object.fromEntries(Object.entries(rows).map(([key,list])=>[key,list.length]))};
}

export function readMentionsThrough(doc,access,eventId){
  const key=access.login?.toLowerCase()||'本地用户';
  const at=doc.board?.activity?.find(e=>e.id===eventId&&e.mentions?.includes(key))?.at;
  if(!at)return null;
  doc.board.read??={};
  if(at<=(doc.board.read[key]||''))return false;
  Object.defineProperty(doc.board.read,key,{value:at,enumerable:true,writable:true,configurable:true});
  return true;
}
