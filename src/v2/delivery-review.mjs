import {createHash} from 'node:crypto';
import {designKeys} from './delivery.mjs';
import {safeText} from './redact.mjs';

const sameDesign=(a,b)=>Boolean(a&&b&&designKeys.every(key=>a[key]===b[key]));
const maxWorkItems=12;

export function baselineChanges(doc,revs){
  return revs?designKeys.filter(key=>revs[key]!==doc.delivery?.versions?.[key]?.rev||
    revs[key]!==doc.delivery?.versions?.[key]?.confirmedRev):[];
}

export function pullBaseline(doc,task){
  if(!task.pull)return null;
  const revs=task.pull.baselineRevs||null;
  const current=doc.delivery?.baseline?.revs||null;
  const changed=baselineChanges(doc,revs);
  const state=task.pull.repo!==doc.github?.fullName?'foreign':!revs?'unrecorded':sameDesign(revs,current)?'current':'stale';
  return {state,revs,current:state==='current',changed,confirmed:Boolean(current)};
}

function reviewWorkItems(doc,number){
  const repo=doc.github?.fullName;
  return doc.framework.tasks.filter(task=>number&&((task.pull?.repo===repo&&task.pull?.number===number)||
    (!task.pull&&task.aiRun?.pr===number&&(!task.aiRun.repo||task.aiRun.repo===repo))))
    .map(({id,title,module,note,acceptance})=>({id,title,module,note,acceptance}))
    .sort((a,b)=>a.id.localeCompare(b.id));
}

export function reviewScope(doc,number){
  const items=reviewWorkItems(doc,number);
  const design=designKeys.map(key=>doc.delivery?.versions?.[key]?.rev||0);
  const input=[doc.github?.fullName,design,doc.delivery?.baseline?.revs||null,items];
  const hash=createHash('sha256').update(JSON.stringify(input)).digest('hex');
  const workItems=items.slice(0,maxWorkItems).map(row=>({...row,note:safeText(row.note,1000)}));
  return {hash,workItems,omitted:items.length-workItems.length};
}

export function reviewFreshness(doc,review){
  if(doc.delivery?.stale)return 'draft';
  if(review.baselineBound&&!sameDesign(review.designRevs,doc.delivery?.baseline?.revs))return 'design';
  if(review.scopeHash&&review.scopeHash!==reviewScope(doc,review.pr).hash)return 'scope';
  if(!review.scopeHash&&review.pr)return 'unrecorded';
  return 'current';
}

const messages={
  draft:'设计基线已过期，请重新确认后再审核',
  design:'设计基线已更新，请按当前基线重新审核',
  scope:'设计或关联工作项的审核范围已变化，请重新审核',
  unrecorded:'旧审核没有记录关联工作项的版本，请重新审核',
};
export function reviewBlock(doc,review){
  return messages[reviewFreshness(doc,review)]||'';
}
