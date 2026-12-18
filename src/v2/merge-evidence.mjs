const acceptedConclusions=new Set(['success','neutral','skipped']);

export function assessMergeEvidence(checks,local,review){
  const commands=new Map();
  for(const item of local){
    if(item.kind==='check'&&['passed','failed','timeout'].includes(item.status)&&!commands.has(item.command)){
      commands.set(item.command,item);
    }
  }
  const latest=[...commands.values()];
  const passed=latest.some(item=>item.status==='passed')||checks.items.some(item=>item.status==='completed'&&item.conclusion==='success');
  const blocked=latest.some(item=>['failed','timeout'].includes(item.status))?'当前提交的 Weft 隔离检查未通过':
    checks.partial||checks.items.some(item=>item.status!=='completed'||!acceptedConclusions.has(item.conclusion))?
      '当前提交的 GitHub 检查仍在运行、未通过或结果不完整':'';
  const reasons=[
    ...(review&&review.verdict!=='pass'?['AI 审核建议返修']:[]),
    ...(review?.stats?.partial?['AI 仅审核了部分差异']:[]),
    ...(review?.stats?.omittedWorkItems?['有 '+review.stats.omittedWorkItems+' 个关联工作项未纳入 AI 审核']:[]),
    ...(!passed?['当前提交没有通过的检查证据']:[]),
    ...(blocked?[blocked]:[]),
  ];
  return {passed:Boolean(passed),blocked,needsNote:reasons.length>0,reasons};
}
