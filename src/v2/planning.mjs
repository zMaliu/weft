import {randomUUID} from 'node:crypto';
import {safeText} from './redact.mjs';

function requireValid(ok,message) {
  if(!ok) throw Object.assign(new Error(message),{status:422});
}
export const types=['Epic','Story','Task','Bug'];
export const states=['todo','doing','blocked','done'];
export const planKinds=['sprint','milestone','release'];
const clean=s=>String(s??'').trim();
const date=()=>new Date().toISOString();
const validDay=value=>/^\d{4}-\d{2}-\d{2}$/.test(value)&&Number.isFinite(Date.parse(value))&&new Date(value).toISOString().slice(0,10)===value;
const itemKeys=['id','module','title','status','priority','estimate','assignee','acceptance','blocker','branch','note','parent','sprint','milestone','release','due','type','dependsOn'];
const ownerOnly=access=>{if(access.role!=='owner')throw Object.assign(new Error('需要项目负责人权限'),{status:403});};
const graphGuard=()=>Object.assign(new Error('工作项仍有依赖、分工或交付记录，无法删除'),{status:409});

export function validateGraph(tasks) {
  const byId=new Map(tasks.map(t=>[t.id,t]));
  requireValid(byId.size===tasks.length,'工作项编号重复');
  const seen=new Set(), stack=new Set();
  function visit(id) {
    if(seen.has(id)) return;
    requireValid(!stack.has(id),'父子关系或任务依赖形成了循环');
    const task=byId.get(id);
    requireValid(task,'引用的工作项不存在');
    stack.add(id);
    for(const key of [task.parent,...(task.dependsOn||[])].filter(Boolean)) visit(key);
    stack.delete(id);
    seen.add(id);
  }
  for(const item of tasks) visit(item.id);
}
export function planningFields(row) {
  const result={};
  for(const key of ['parent','sprint','milestone','release','due']) {
    if(Object.hasOwn(row,key)){
      const value=clean(row[key]);
      requireValid(typeof row[key]==='string'&&value.length<=80 && (key!=='due'||!value||validDay(value)),'日期或计划名称无效');
      result[key]=value;
    }
  }
  if(Object.hasOwn(row,'type')){
    requireValid(types.includes(row.type),'工作项类型无效');
    result.type=row.type;
  }
  if(Object.hasOwn(row,'dependsOn')){
    requireValid(Array.isArray(row.dependsOn)&&row.dependsOn.length<=100&&row.dependsOn.every(k=>typeof k==='string'&&k.trim()),'任务依赖格式错误');
    result.dependsOn=[...new Set(row.dependsOn)];
  }
  return result;
}
export function updateBoard(doc,body,access) {
  const tasks=doc.framework.tasks;
  const actor=access.login?.toLowerCase()||'本地用户';
  const owner=access.role==='owner';
  const members=doc.team.members.flatMap(m=>[m.name,m.login]);
  const board=doc.board??={activity:[],read:{}};
  if(body.plan){
    ownerOnly(access);
    updatePlan(doc,body.plan,actor);
    return;
  }
  if(body.rank){
    ownerOnly(access);
    const {task,before}=body.rank;
    requireValid(task!==before&&tasks.some(t=>t.id===task)&&(!before||tasks.some(t=>t.id===before)),'工作项排序参数无效');
    const index=tasks.findIndex(t=>t.id===task);
    const [row]=tasks.splice(index,1);
    tasks.splice(before?tasks.findIndex(t=>t.id===before):tasks.length,0,row);
    return;
  }
  if(body.remove){
    ownerOnly(access);
    const task=tasks.find(t=>t.id===body.remove);
    requireValid(task,'工作项不存在');
    if(task.status!=='todo'||task.assignee||task.issue||task.aiRun||task.pull||tasks.some(t=>t.parent===task.id||t.dependsOn?.includes(task.id))||
      board.activity.some(e=>e.task===task.id&&e.text))throw graphGuard();
    tasks.splice(tasks.indexOf(task),1);
    return;
  }
  if(body.read===true){
    board.read[actor]=date();
    return;
  }
  if(body.comment){
    const task=tasks.find(t=>t.id===body.task);
    const text=typeof body.comment==='string'?clean(body.comment):'';
    requireValid(task&&text&&text.length<=2000,'评论或任务无效');
    const logins=[...doc.team.members.map(m=>m.login),doc.team.ownerLogin].filter(Boolean).map(s=>s.toLowerCase());
    const mentions=[...new Set([...text.matchAll(/@([\w-]+)/g)].map(m=>m[1].toLowerCase()).filter(login=>logins.includes(login)))];
    board.activity=[...board.activity,{id:randomUUID(),task:task.id,actor,at:date(),text:safeText(text),mentions}].slice(-500);
    return;
  }
  if(body.import){
    ownerOnly(access);
    const list=body.import.workItems;
    requireValid(Array.isArray(list)&&list.every(row=>row&&typeof row==='object'&&!Array.isArray(row)),'导入文件缺少 workItems 数组');
    const ids=new Set(list.map(row=>row.id).filter(Boolean));
    requireValid(!tasks.some(t=>ids.has(t.id)),'导入编号与现有工作项冲突，请更换编号或导入空计划');
    return updateBoard(doc,{items:list.map(row=>Object.fromEntries(Object.entries(row).filter(([k])=>itemKeys.includes(k))))},access);
  }
  requireValid(Array.isArray(body.items)&&body.items.length>0&&body.items.length<=100,'每次可保存 1 至 100 条工作项');
  const seen=new Set();
  for(const row of body.items){
    requireValid(row&&typeof row==='object'&&!Array.isArray(row)&&Object.keys(row).every(key=>itemKeys.includes(key)),'工作项格式错误或包含不可修改的字段');
    if(row.id){requireValid(!seen.has(row.id),'工作项编号重复');seen.add(row.id);}
    let task=tasks.find(t=>t.id===row.id);
    if(!owner&&(!task||!access.editTasks.includes(task.module)||row.assignee!==undefined||(row.module!==undefined&&row.module!==task.module))){
      throw Object.assign(new Error('需要负责人或对应任务的编辑权限'),{status:403});
    }
    if(!task){
      const id=row.id||'T-'+randomUUID().slice(0,8);
      requireValid(typeof id==='string'&&/^[\w-]{1,64}$/.test(id),'编号无效');
      task={id,status:'todo',module:row.module||doc.framework.modules[0]?.id};
      tasks.push(task);
    }
    if(row.module!==undefined) task.module=row.module;
    requireValid(doc.framework.modules.some(m=>m.id===task.module),'请先创建或选择功能模块');
    if(row.assignee!==undefined) requireValid(!row.assignee||['AI',doc.team.owner,doc.team.ownerLogin,...members].includes(row.assignee),'负责人不在团队中');
    if(row.status!==undefined) requireValid(states.includes(row.status),'状态无效');
    if(row.priority!==undefined) requireValid(['P0','P1','P2'].includes(row.priority),'优先级无效');
    if(row.estimate!==undefined) requireValid([1,2,3,5,8].includes(row.estimate),'任务点数无效');
    if(row.acceptance!==undefined) requireValid(Array.isArray(row.acceptance)&&row.acceptance.length<=12&&row.acceptance.every(s=>typeof s==='string'&&s.trim()&&s.length<=300),'验收标准无效');
    for(const key of ['title','status','priority','estimate','assignee','acceptance','blocker','branch','note']){
      if(row[key]!==undefined) {
        if(!['acceptance','estimate'].includes(key)) requireValid(typeof row[key]==='string'&&row[key].length<=2000,'工作项内容过长或格式错误');
        task[key]=typeof row[key]==='string'?clean(row[key]):row[key];
      }
    }
    requireValid(task.title,'请填写标题');
    Object.assign(task,planningFields(row));
  }
  validateGraph(tasks);
}

export function updatePlan(doc,row,actor){
  requireValid(row&&typeof row==='object'&&!Array.isArray(row)&&Object.keys(row).every(key=>['kind','name','status','start','target','summary'].includes(key)),'计划格式无效');
  const {kind}=row;
  const name=clean(row.name);
  requireValid(planKinds.includes(kind)&&typeof row.name==='string'&&name.length>0&&name.length<=80,'计划名称和类型无效');
  const board=doc.board;
  const plans=board.plans??=[];
  let plan=plans.find(p=>p.kind===kind&&p.name===name);
  if(!plan){
    requireValid(plans.length<200,'项目计划数量已达到上限');
    plan={kind,name,status:'planned',start:'',target:'',summary:''};
    plans.push(plan);
  }
  const status=row.status??plan.status;
  requireValid(['planned','active','done'].includes(status),'计划状态无效');
  const start=row.start??plan.start,target=row.target??plan.target;
  requireValid((start===''||validDay(start))&&(target===''||validDay(target))&&(!start||!target||start<=target),'计划起止日期无效');
  const summary=row.summary??plan.summary;
  requireValid(typeof summary==='string'&&summary.length<=4000,'说明不能超过 4000 字');
  const tasks=doc.framework.tasks.filter(t=>t[kind]===name);
  if(status==='done'&&plan.status!=='done'&&(!tasks.length||tasks.some(t=>t.status!=='done')))throw Object.assign(new Error('完成计划前请关联工作项并完成验收'),{status:409});
  Object.assign(plan,{status,start,target,summary:safeText(summary),updatedAt:date()});
  if(status==='done'&&!plan.completedAt){
    plan.completedAt=plan.updatedAt;
    plan.completion={items:tasks.length,points:tasks.reduce((sum,task)=>sum+task.estimate,0)};
  }
  if(status!=='done'){
    delete plan.completedAt;
    delete plan.completion;
  }
  board.rev=(board.rev||0)+1;
  board.activity=[...board.activity,{id:randomUUID(),at:plan.updatedAt,actor,plan:name,kind,status,text:'更新'+({sprint:'迭代',milestone:'里程碑',release:'发布'})[kind]+' '+safeText(name),mentions:[]}].slice(-500);
}

export function trackBoard(doc,before,actor,at) {
  const prior=new Map((before?.framework.tasks||[]).map(t=>[t.id,t]));
  const board=doc.board??={activity:[],read:{}};
  for(const t of doc.framework.tasks){
    const old=prior.get(t.id);
    prior.delete(t.id);
    if(JSON.stringify(t)===JSON.stringify(old))continue;
    t.createdAt=old?.createdAt||at;
    t.startedAt=old?.startedAt||(t.status==='doing'?at:'');
    t.completedAt=t.status==='done'?(old?.completedAt||at):'';
    const user=doc.team.members.find(m=>[m.name,m.login].includes(t.assignee));
    board.activity.push({id:randomUUID(),at,actor,task:t.id,status:t.status,from:old?.status,
      mentions:user?.login&&old?.assignee!==t.assignee?[user.login.toLowerCase()]:[],title:t.title});
  }
  for(const t of prior.values()) board.activity.push({id:randomUUID(),at,actor,task:t.id,title:t.title,status:'removed'});
  board.activity=board.activity.slice(-500);
  if(!before||board.activity.at(-1)?.at===at){
    const tasks=doc.framework.tasks;
    const day=at.slice(0,10);
    const left=tasks.filter(t=>t.status!=='done').reduce((n,t)=>n+t.estimate,0);
    const sprint=Object.fromEntries([...new Set(tasks.map(t=>t.sprint).filter(Boolean))].map(name=>{
      const rows=tasks.filter(t=>t.sprint===name), closed=rows.filter(t=>t.status==='done');
      return [name,{left:rows.filter(t=>t.status!=='done').reduce((n,t)=>n+t.estimate,0),total:rows.length,done:closed.length,points:closed.reduce((n,t)=>n+t.estimate,0)}];
    }));
    board.history=[...(board.history||[]).filter(h=>h.day!==day),{day,left,total:tasks.length,done:tasks.filter(t=>t.status==='done').length,sprint}].slice(-365);
  }
}
