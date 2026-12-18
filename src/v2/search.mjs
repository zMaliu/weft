import {safeText} from './redact.mjs';

export const searchKinds=['project','requirement','module','interface','decision','scenario','task','plan','idea'];
const normalize=value=>safeText(value,4000).normalize('NFKC').toLowerCase();

function* documents(doc){
  const {project,clarify,framework,architecture,board,github}=doc;
  const projectHref='#/p/'+encodeURIComponent(project.id);
  const result=(kind,title,values,route='')=>({kind,title,values,href:projectHref+route,project:{id:project.id,name:project.name}});
  yield result('project',project.name,[project.idea,github?.fullName]);
  if(clarify.summary){
    const {goal,users,inScope,outOfScope,constraints,success}=clarify.summary;
    yield result('requirement',goal||'需求摘要',[users,...inScope,...outOfScope,...constraints,...success],'?step=clarify');
  }
  for(const m of framework.modules)yield result('module',m.name,[m.id,m.responsibility,...m.outOfScope],'?step=framework');
  for(const i of framework.interfaces)yield result('interface',i.method+' '+i.path,[i.id,i.name,i.auth,i.request,i.response,...i.errors],'?step=architecture');
  for(const d of architecture.decisions)yield result('decision',d.question,[d.choice,d.why],'?step=architecture');
  for(const d of doc.progress.decisions)yield result('decision',d.text,[],'?step=progress');
  for(const s of doc.scenarios)yield result('scenario',s.title,[s.id,s.description],'?step=framework');
  for(const t of framework.tasks)yield result('task',t.title,[t.id,t.note,t.assignee,t.blocker,...(t.acceptance||[])],
    '?'+new URLSearchParams({view:'board',task:t.id}));
  for(const p of board?.plans||[])yield result('plan',p.name,[p.summary,p.start,p.target],
    '?'+new URLSearchParams({view:'board',plan:JSON.stringify([p.kind,p.name])}));
}

export function searchWorkspace(docs,ideas,{query,kind='',project='',offset=0,limit=24}){
  const needle=normalize(query).trim();
  const terms=[...new Set(needle.split(/\s+/).filter(Boolean))];
  const candidates=function*(){
    for(const doc of docs)if(!project||doc.project.id===project)yield* documents(doc);
    if(!project)for(const idea of ideas)yield {kind:'idea',title:idea.name,values:[idea.idea],href:'#/ideas/'+encodeURIComponent(idea.id)};
  };
  const matches=[];
  if(!terms.length)return {total:0,items:[],nextOffset:null};
  let index=0;
  for(const row of candidates()){
    if(kind&&kind!==row.kind)continue;
    const title=normalize(row.title);
    const values=row.values.filter(Boolean).map(value=>safeText(value,4000));
    const body=values.map(normalize).join('\n');
    if(!terms.every(term=>title.includes(term)||body.includes(term)))continue;
    const first=values.find(v=>terms.some(term=>normalize(v).includes(term)))||values[0]||'';
    const at=normalize(first).indexOf(terms.find(term=>normalize(first).includes(term))||'');
    const start=Math.max(0,at-45);
    const snippet=(start?'…':'')+first.slice(start,start+180)+(first.length>start+180?'…':'');
    const score=(title===needle?40:title.includes(needle)?20:0)+terms.filter(term=>title.includes(term)).length*4;
    matches.push({score,index:index++,item:{kind:row.kind,title:safeText(row.title,180),snippet,href:row.href,
      ...(row.project?{project:{...row.project,name:safeText(row.project.name,120)}}:{})}});
  }
  matches.sort((a,b)=>b.score-a.score||a.index-b.index);
  return {total:matches.length,items:matches.slice(offset,offset+limit).map(x=>x.item),
    nextOffset:offset+limit<matches.length?offset+limit:null};
}
