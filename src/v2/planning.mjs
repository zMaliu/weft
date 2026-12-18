import {randomUUID} from 'node:crypto';

function requireValid(ok,message) {
  if(!ok) throw Object.assign(new Error(message),{status:422});
}
export const types=['Epic','Story','Task','Bug'];
export const states=['todo','doing','blocked','done'];
const clean=s=>String(s??'').trim();
const date=()=>new Date().toISOString();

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
      requireValid(value.length<=80 && (key!=='due'||!value||(/^\d{4}-\d\d-\d\d$/.test(value)&&Number.isFinite(Date.parse(value)))),'日期或计划名称无效');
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
  const actor=access.login||'本地用户';
  const owner=access.role==='owner';
  const members=doc.team.members.flatMap(m=>[m.name,m.login]);
  const board=doc.board??={activity:[],read:{}};
  if(body.read===true){
    board.read[actor]=date();
    return;
  }
  if(body.comment){
    const task=tasks.find(t=>t.id===body.task);
    const text=clean(body.comment);
    requireValid(task&&text&&text.length<=2000,'评论或任务无效');
    const mentions=[...text.matchAll(/@([\w-]+)/g)].map(m=>m[1]).filter(login=>members.includes(login));
    board.activity=[...board.activity,{id:randomUUID(),task:task.id,actor,at:date(),text,mentions}].slice(-500);
    return;
  }
  requireValid(Array.isArray(body.items)&&body.items.length>0&&body.items.length<=100,'每次可保存 1 至 100 条工作项');
  for(const row of body.items){
    requireValid(row&&typeof row==='object','工作项格式错误');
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
      mentions:user&&old?.assignee!==t.assignee?[user.login]:[],title:t.title});
  }
  for(const t of prior.values()) board.activity.push({id:randomUUID(),at,actor,task:t.id,title:t.title,status:'removed'});
  board.activity=board.activity.slice(-500);
  if(!before||board.activity.at(-1)?.at===at){
    const tasks=doc.framework.tasks;
    const day=at.slice(0,10);
    const left=tasks.filter(t=>t.status!=='done').reduce((n,t)=>n+t.estimate,0);
    board.history=[...(board.history||[]).filter(h=>h.day!==day),{day,left,total:tasks.length,done:tasks.filter(t=>t.status==='done').length}].slice(-365);
  }
}
