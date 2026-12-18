import {designKeys} from '../src/v2/delivery.mjs';
import {pullBaseline,reviewFreshness} from '../src/v2/delivery-review.mjs';
import {v2Error} from '../src/v2/store.mjs';

const complete={
  requirements:d=>d.clarify.summary?.goal&&d.clarify.summary.users,
  framework:d=>d.framework.modules.length&&d.framework.tech.length,
  interfaces:d=>d.framework.interfaces.length,
  architecture:d=>d.architecture.layers.length&&d.architecture.folders.length&&d.architecture.decisions.length,
};
const missing={
  requirements:'请填写目标用户和项目目标',
  framework:'请至少填写一个功能模块及一项技术选型',
  interfaces:'请至少定义一条接口',
  architecture:'请至少填写一项分层、一个目录及一项架构决策',
};

export function baselineProposal(doc,keys,mode){
  if(!Array.isArray(keys)||!keys.length||new Set(keys).size!==keys.length||
    keys.some(key=>!designKeys.includes(key))||(mode==='stepwise'&&keys.length!==1)){
    throw v2Error(422,mode==='stepwise'?'逐步审批每次只能确认一种设计产物':'请选择不重复的设计产物');
  }
  const versions=doc.delivery?.versions||{};
  const artifactRevs=Object.fromEntries(designKeys.map(key=>[key,versions[key]?.rev||0]));
  const pendingKeys=keys.filter(key=>!artifactRevs[key]||versions[key]?.confirmedRev!==artifactRevs[key]);
  const errors=pendingKeys.filter(key=>!artifactRevs[key]||!complete[key](doc)).map(key=>({artifact:key,message:missing[key]}));
  if(errors.length)throw v2Error(422,errors.map(e=>e.message).join('。'),{errors});
  const artifacts=pendingKeys.map(name=>({name,rev:artifactRevs[name]}));
  const changes=artifacts.map(({name,rev})=>{
    const previousRev=doc.baseline?.revs?.[name]||versions[name]?.confirmedRev||null;
    return {artifact:name,summary:previousRev===rev?'重新确认 v'+rev:previousRev?'v'+previousRev+' → v'+rev:'首次确认 v'+rev};
  });
  const tasks=doc.framework.tasks;
  const pending=designKeys.filter(key=>!keys.includes(key)&&
    (!artifactRevs[key]||artifactRevs[key]!==versions[key]?.confirmedRev));
  const affected=tasks.filter(task=>task.pull?.state==='open'&&pullBaseline(doc,task)?.state==='stale');
  const risks=affected.length?['有 '+affected.length+' 项已关联开放 PR 的工作项使用旧基线，重新确认后仍需核对。']:[];
  if(keys.includes('requirements')&&['inScope','outOfScope','constraints','success'].some(key=>!doc.clarify.summary?.[key]?.length))
    risks.push('建议补充尚未填写的范围、约束或成功标准。');
  if(keys.includes('framework')&&doc.framework.modules.length<3)risks.push('功能模块较少，请确认职责和边界已覆盖首版范围。');
  if(keys.includes('interfaces')&&doc.framework.interfaces.length<3)risks.push('接口较少，请核对关键用户场景是否已有对应接口。');
  if(keys.includes('architecture')&&(doc.architecture.layers.length<2||doc.architecture.folders.length<4||doc.architecture.decisions.length<2))
    risks.push('建议补充关键分层、目录职责和架构取舍。');
  const nextSteps=pending.length?'还有 '+pending.length+' 项设计产物待确认。':'批准后可按当前设计开展任务并重新审核受影响的 PR。';
  const confirmedRevs=Object.fromEntries(designKeys.map(key=>[key,versions[key]?.confirmedRev??null]));
  return {artifacts,changes,risks,tasksCount:tasks.length,nextSteps,artifactRevs,confirmedRevs};
}

export function sameApprovalVersion(doc,pending){
  if(pending.details.repo!==doc.github?.fullName)return false;
  const guard=pending.kind==='merge'?pending.details.guard:null;
  if(guard?.scope){
    const review=doc.reviews.find(row=>row.pr===guard.pr);
    return Boolean(review&&review.id===guard.review&&review.scopeHash===guard.scope&&reviewFreshness(doc,review)==='current'&&
      review.commit===guard.head&&review.baseCommit===guard.base&&review.base===guard.baseBranch&&doc.github?.defaultBranch===guard.baseBranch);
  }
  if(pending.kind!=='baseline'||!pending.artifactRevs)return pending.details.rev===doc.delivery?.rev;
  return sameDesignVersion(doc,pending.artifactRevs,pending.details.confirmedRevs);
}

export function sameDesignVersion(doc,revs,confirmed){
  return designKeys.every(key=>(doc.delivery?.versions?.[key]?.rev||0)===revs[key]&&
    (!confirmed||(doc.delivery?.versions?.[key]?.confirmedRev??null)===confirmed[key]));
}
