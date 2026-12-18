const acceptedConclusions=new Set(['success','neutral','skipped']);

export function assessMergeEvidence(checks,local,review){
  const latest=local.find(item=>item.kind==='check');
  const passed=latest?.status==='passed'||checks.items.some(item=>item.status==='completed'&&item.conclusion==='success');
  const blocked=latest?.status==='failed'?'当前提交的 Weft 隔离检查未通过':
    checks.partial||checks.items.some(item=>item.status!=='completed'||!acceptedConclusions.has(item.conclusion))?
      '当前提交的 GitHub 检查仍在运行、未通过或结果不完整':'';
  const reasons=[
    ...(review&&review.verdict!=='pass'?['AI 审核建议返修']:[]),
    ...(review?.stats?.partial?['AI 仅审核了部分差异']:[]),
    ...(!passed?['当前提交没有通过的检查证据']:[]),
    ...(blocked?[blocked]:[]),
  ];
  return {passed:Boolean(passed),blocked,needsNote:reasons.length>0,reasons};
}
