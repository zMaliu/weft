import {safeText} from './redact.mjs';
import {pullBaseline,reviewFreshness} from './delivery-review.mjs';

export function setTaskPull(task,repo,pr,baseline) {
  const samePull=task.pull?.repo===repo&&task.pull.number===pr.number;
  const baselineRevs=samePull?task.pull.baselineRevs:baseline?.revs;
  task.pull={
    repo,number:pr.number,branch:pr.head,base:pr.base,sha:pr.headSha,
    state:pr.merged?'merged':pr.state==='closed'?'closed':'open',
    mergeCommit:pr.merged?pr.mergeCommit:'',
    ...(baselineRevs?{baselineRevs:{...baselineRevs}}:{}),
  };
  if(pr.merged)task.status='done';
  else if(pr.state==='open'&&task.status==='todo')task.status='doing';
  return task.pull;
}

export function appendReviewAudit(doc,review,actor,action,at=new Date().toISOString()){
  doc.reviewAudit=[...(doc.reviewAudit||[]),{at,actor,review:review.id,pr:review.pr,commit:review.commit,action}].slice(-100);
}

export function reviewedMergeMatches(pr,review){
  return Boolean(pr.number===review.pr&&pr.merged&&/^[a-f0-9]{40}$/i.test(pr.mergeCommit)&&
    /^[a-f0-9]{40}$/i.test(review.commit)&&pr.headSha===review.commit&&pr.base===review.base);
}

export function matchesScaffoldPull(scaffold,repo,pr){
  return Boolean(scaffold?.pr&&scaffold.pr===pr.number&&scaffold.branch===pr.head&&
    (scaffold.prUrl
      ? scaffold.prUrl.toLowerCase()===('https://github.com/'+repo+'/pull/'+pr.number).toLowerCase()
      : scaffold.commit===pr.headSha));
}

export function recordReviewedMerge(doc,review,pr,actor,{observed=false}={}){
  if(!reviewedMergeMatches(pr,review)||review.status==='merged')return false;
  const at=new Date().toISOString();
  review.status='merged';
  review.mergedAt=pr.mergedAt||at;
  review.mergeCommit=pr.mergeCommit;
  appendReviewAudit(doc,review,actor,observed?'merge_synced':'merged',at);
  const repo=doc.github.fullName;
  doc.github.pulls=doc.github.pulls.filter(item=>item.number!==pr.number);
  for(const task of doc.framework.tasks){
    const matchesPull=task.pull?.repo===repo&&task.pull.number===pr.number;
    const matchesRun=task.aiRun?.pr===pr.number&&(!task.aiRun.repo||task.aiRun.repo===repo);
    if(matchesPull&&task.pull.state!=='merged')setTaskPull(task,repo,pr);
    if(matchesRun&&(matchesPull||!task.pull)){task.aiRun.status='merged';task.status='done';}
  }
  const scaffold=doc.scaffold;
  if(matchesScaffoldPull(scaffold,repo,pr)){
    scaffold.status='merged';
    scaffold.mergedAt=review.mergedAt;
  }
  return true;
}

export function canSyncApprovedReview(review){
  return review.status==='approved'&&review.pr>0&&review.human?.approved===true&&review.human.via==='approval'&&
    /^ap_[a-f0-9]{8}$/.test(review.human.approvalId||'');
}

export function taskEvidence(doc,task) {
  const pull=task.pull||null;
  const baseline=pullBaseline(doc,task);
  const checks=(doc.checks||[]).filter(c=>c.taskId===task.id||(pull?.sha&&pull.repo===doc.github?.fullName&&c.commit===pull.sha))
    .slice(0,10).map(c=>({id:c.id,at:c.at,status:c.status,phase:c.phase,commit:c.commit||'',
      current:Boolean(pull?.sha&&pull.repo===doc.github?.fullName&&c.commit===pull.sha)}));
  const reviews=pull?.sha&&pull.repo===doc.github?.fullName?(doc.reviews||[]).filter(r=>r.pr===pull.number&&r.commit===pull.sha).slice(0,5)
    .map(r=>({id:r.id,verdict:r.verdict,status:r.status,human:r.human?.approved===true,at:r.at,
      freshness:reviewFreshness(doc,r),mergeCommit:r.mergeCommit||''})):[];
  return {pull,baseline,checks,reviews};
}

export function taskHandoff(doc,task) {
  if(!doc.delivery?.baseline||!doc.baseline)throw Object.assign(new Error('请先确认当前开发基线'),{status:409});
  const project=doc.project,repo=doc.github;
  const module=doc.framework.modules.find(x=>x.id===task.module);
  const related=doc.framework.interfaces.filter(x=>x.module===task.module);
  const dependencies=(task.dependsOn||[]).map(id=>doc.framework.tasks.find(t=>t.id===id)).filter(Boolean);
  const rows=[['项目',project.name],['工作项',task.id+' · '+task.title],['负责人',task.assignee||'待分配'],
    ['仓库',repo?'https://github.com/'+repo.fullName:'未关联'],['建议开发分支',task.branch||'由团队协商'],
    ['目标分支',repo?.defaultBranch||'由团队协商'],['设计基线',JSON.stringify(doc.baseline.revs)],
    ['需求目标',doc.clarify.summary?.goal],['模块',module&&module.id+' · '+module.name+' · '+module.responsibility],
    ['任务说明',task.note],['验收标准',task.acceptance?.map(text=>'- '+text).join('\n')],
    ['相关接口',related.map(api=>'- '+api.id+' '+api.method+' '+api.path+' · '+api.name+'\n  请求 '+api.request+'\n  响应 '+api.response+'\n  权限 '+api.auth).join('\n')],
    ['前置工作项',dependencies.map(t=>'- '+t.id+' '+t.title+' · '+t.status).join('\n')]];
  const content=rows.filter(([,value])=>value).map(([heading,value])=>'## '+heading+'\n\n'+safeText(value,3000)).join('\n\n');
  return '# Weft 开发交接\n\n'+content+'\n\n## 反馈交付\n\n在团队确认的分支上完成工作和检查。发起 PR 后在 Weft 的工作项录入 PR 编号，负责人将复核代码和检查。\n';
}
