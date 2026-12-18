// v6.2 进度步骤：任务 × GitHub Issues、自动同步卡片、任务状态静默更新。
import { api, esc, fmtWhen, showToast } from './lib.js';
import {bindCheckForm,checkFormHTML,checkHistoryHTML} from './checks.js';
import {designNames,needsBaselineReview,reviewWarnings} from './delivery-review.js';

const STATUS = [
  { key: 'todo', label: '待办' },
  { key: 'doing', label: '进行中' },
  { key: 'blocked', label: '阻塞' },
  { key: 'done', label: '完成' },
];

function tasksOf(data) {
  return (data.framework && Array.isArray(data.framework.tasks)) ? data.framework.tasks : [];
}

export function pullSyncNotice({recovered=[],unresolved=[],unavailable=[]}={}){
  const parts=[];
  if(recovered.length)parts.push('已补登记 '+recovered.length+' 个 PR 的合并结果');
  if(unresolved.length)parts.push('还有 '+unresolved.length+' 个 PR 未确认匹配的合并');
  if(unavailable.length)parts.push('暂时无法读取 '+unavailable.length+' 个 PR，请重试');
  return {message:parts.join('。')||'已同步 GitHub，暂无需要补登记的合并',tone:unavailable.length?'bad':'ok'};
}

function counts(tasks) {
  return {
    total: tasks.length,
    doing: tasks.filter((t) => t.status === 'doing').length,
    blocked: tasks.filter((t) => t.status === 'blocked').length,
    done: tasks.filter((t) => t.status === 'done').length,
  };
}

function issueUrl(github, task) {
  if (!github || !github.fullName || !Number(task.issue)) return '';
  return 'https://github.com/' + github.fullName + '/issues/' + Number(task.issue);
}

function issueLinkHTML(github, task) {
  const url = issueUrl(github, task);
  if (!url) return '';
  return '<a class="task-issue mono" href="' + esc(url) + '" target="_blank" rel="noopener">#' +
    Number(task.issue) + ' <span aria-hidden="true">↗</span></a>';
}

function taskRow(task, github, editable, assignable, members) {
  const status = STATUS.some((s) => s.key === task.status) ? task.status : 'todo';
  const blocked = status === 'blocked';
  return '<div class="task-row" data-task="' + esc(task.id) + '" data-status="' + status + '">' +
    '<div class="task-main">' +
      '<span class="task-title-wrap">' +
        '<span class="task-title">' + esc(task.title || '未命名任务') + '</span>' +
        issueLinkHTML(github, task) +
      '</span>' +
      (assignable ? '<input class="line-input task-assignee" data-task-assignee aria-label="负责人" placeholder="负责人"' +
        (members.length ? ' list="task-members"' : '') + ' value="' + esc(task.assignee || '') + '">' :
        (task.assignee ? '<span class="task-assignee">' + esc(task.assignee) + '</span>' : '')) +
      (editable ? '<input class="line-input task-branch" data-task-branch aria-label="协商后的分支" placeholder="分支由负责人与成员协商" value="' + esc(task.branch || '') + '">' :
        (task.branch ? '<span class="task-branch">' + esc(task.branch) + '</span>' : '')) +
      (editable ? '<select class="status-select" data-task-status aria-label="状态">' +
        STATUS.map((s) => '<option value="' + s.key + '"' + (s.key === status ? ' selected' : '') + '>' + s.label + '</option>').join('') +
        '</select>' : '<span class="status-select" data-task-status-text>' + STATUS.find((item) => item.key === status).label + '</span>') +
    '</div>' +
    (editable ? '<div class="task-ai-work"><div class="task-ai-field"><textarea class="line-input task-ai-instruction" data-task-ai-instruction rows="2" maxlength="4000" aria-label="AI 编码要求" placeholder="描述这项任务希望实现的改动…"></textarea>' +
      '<small class="task-ai-hint"><span>输入修改要求，AI 会创建待审核 PR</span><span data-task-ai-count>0/4000</span></small></div>' +
      '<button type="button" class="btn btn--text" data-action="ai-task" disabled>AI 实现</button></div>' : '') +
    '<details class="task-tools"><summary>' + esc(task.priority || 'P1') + ' · 验收标准（' + (task.acceptance || []).length + '）</summary>' +
    (editable ? '<label>优先级 <select data-task-priority>' + ['P0','P1','P2'].map(priority =>
      '<option' + (priority === (task.priority || 'P1') ? ' selected' : '') + '>' + priority + '</option>').join('') +
      '</select></label><label>验收标准（每行一条）<textarea class="line-input" rows="3" data-task-acceptance>' + esc((task.acceptance || []).join('\n')) + '</textarea></label>'
      : '<ul>' + (task.acceptance || []).map(line => '<li>' + esc(line) + '</li>').join('') + '</ul>') + '</details>' +
    (task.aiRun ? '<div class="task-ai-result"><a href="' + esc(task.aiRun.prUrl || '#') + '" target="_blank" rel="noopener">AI PR #' + Number(task.aiRun.pr || 0) + ' · ' + esc(task.aiRun.branch || '') + ' ↗</a>' +
      (task.aiRun.summary ? '<p>' + esc(task.aiRun.summary) + '</p>' : '') +
      (task.aiRun.notes ? '<p class="review-hint">' + esc(task.aiRun.notes) + '</p>' : '') + '</div>' : '') +
    '<input class="line-input blocker-input" data-task-blocker aria-label="阻塞原因" placeholder="阻塞原因" value="' + esc(task.blocker || '') + '"' + (editable ? '' : ' readonly') +
      (blocked ? '' : ' hidden') + '>' +
  '</div>';
}

function moduleName(data, id) {
  const found = ((data.framework && data.framework.modules) || []).find((m) => m.id === id);
  return found ? found.name : (id || '未指定模块');
}

function planModuleOptions(data, selected) {
  const modules = (data.framework && data.framework.modules) || [];
  const known = modules.some((m) => m.id === selected);
  return (known ? '' : '<option value="" selected>未指定模块</option>') +
    modules.map((m) => '<option value="' + esc(m.id) + '"' + (m.id === selected ? ' selected' : '') + '>' + esc(m.name) + '</option>').join('');
}

function taskPlanPreviewHTML(data, busy) {
  const draft = data.taskPlanDraft;
  if (!draft || !Array.isArray(draft.tasks) || !draft.tasks.length) return '';
  const disabled = busy ? ' disabled' : '';
  return '<section class="task-plan-preview">' +
    '<div class="task-plan-head"><span class="field-label mono">任务规划预览</span>' +
      '<span class="task-plan-meta mono">' + draft.tasks.length + ' 个任务 · 逐行可编辑</span></div>' +
    '<div class="task-plan-list">' + draft.tasks.map((task, index) =>
      '<div class="task-plan-row" data-plan-index="' + index + '">' +
        '<input class="line-input plan-title" data-plan-field="title" value="' + esc(task.title || '') + '" placeholder="任务标题"' + disabled + '>' +
        '<select class="line-select plan-module" data-plan-field="module"' + disabled + '>' + planModuleOptions(data, task.module) + '</select>' +
        '<input class="line-input plan-assignee" data-plan-field="assignee" value="' + esc(task.assignee || '') + '" placeholder="负责人"' + disabled + '>' +
        '<input class="line-input plan-branch" data-plan-field="branch" value="' + esc(task.branch || '') + '" placeholder="与任务成员协商后填写"' + disabled + '>' +
        '<select class="line-select plan-estimate" data-plan-field="estimate"' + disabled + '>' +
          [1, 2, 3, 5, 8, 13].map((n) => '<option value="' + n + '"' + (Number(task.estimate) === n ? ' selected' : '') + '>' + n + ' 点</option>').join('') +
        '</select>' +
      '</div>').join('') + '</div>' +
    '<input class="line-input task-plan-instruction" data-plan-instruction placeholder="让 AI 调整：说明调整方向（可选）"' + (busy ? ' disabled' : '') + '>' +
    '<div class="task-plan-actions">' +
      '<button type="button" class="btn" data-action="apply-plan"' + (busy ? ' disabled' : '') + '>应用任务草稿</button>' +
      '<button type="button" class="btn btn--text" data-action="discard-plan"' + (busy ? ' disabled' : '') + '>丢弃</button>' +
      '<button type="button" class="btn btn--text" data-action="regenerate-plan"' + (busy ? ' disabled' : '') + '>让 AI 调整</button>' +
    '</div>' +
  '</section>';
}

function numbersHTML(data) {
  const c = counts(tasksOf(data));
  return '<div class="numbers">' +
    '<div class="number"><b data-num="total">' + c.total + '</b><span class="mono">总数</span></div>' +
    '<div class="number"><b data-num="done">' + c.done + '</b><span class="mono">已完成</span></div>' +
    '<div class="number"><b data-num="doing">' + c.doing + '</b><span class="mono">进行中</span></div>' +
    '<div class="number"><b data-num="blocked">' + c.blocked + '</b><span class="mono">阻塞</span></div>' +
  '</div>';
}

function adviceHTML(advice) {
  if (!advice || !Array.isArray(advice.items) || !advice.items.length) return '';
  const items = advice.items.slice(0, 3);
  return '<details class="advice-fold">' +
    '<summary><span>AI 建议</span><span class="mono">展开</span></summary>' +
    '<ol class="advice-list">' + items.map((item) => '<li>' + esc(item) + '</li>').join('') + '</ol>' +
  '</details>';
}

function relativeTime(iso) {
  if (!iso) return '';
  const t = new Date(iso).getTime();
  if (!Number.isFinite(t)) return '';
  const diff = Date.now() - t;
  const min = Math.round(diff / 60000);
  if (min < 1) return '刚刚';
  if (min < 60) return min + ' 分钟前';
  const hours = Math.round(min / 60);
  if (hours < 24) return hours + ' 小时前';
  const days = Math.round(hours / 24);
  if (days < 30) return days + ' 天前';
  const months = Math.round(days / 30);
  if (months < 12) return months + ' 个月前';
  return Math.round(months / 12) + ' 年前';
}

function truncateText(value, max) {
  const text = String(value || '').replace(/\s+/g, ' ').trim();
  return text.length > max ? text.slice(0, max) + '…' : text;
}

function branchesHTML(github) {
  const branches = Array.isArray(github.branches) ? github.branches.filter((b) => b && b.name) : [];
  if (!branches.length) return '';
  const latest = branches.find((b) => b.date) || branches[0];
  const when = relativeTime(latest.date) || '—';
  const message = truncateText(latest.message, 42) || '无提交说明';
  const summary = '<p class="github-branch-summary mono">分支 ' + branches.length +
    ' · 最近推送 ' + esc(latest.name) + ' ' + esc(when) + ' · ' + esc(message) + '</p>';
  const rows = branches.slice(0, 5).map((branch) => {
    const url = branch.url || ((github.url || ('https://github.com/' + (github.fullName || ''))) + '/tree/' + encodeURIComponent(branch.name));
    return '<li class="branch-row">' +
      '<a class="branch-link" href="' + esc(url) + '" target="_blank" rel="noopener">' +
        '<span class="branch-name mono">' + esc(branch.name) + '</span>' +
        '<span class="branch-meta mono">' + esc(relativeTime(branch.date) || '—') + '</span>' +
        '<span class="branch-msg">' + esc(truncateText(branch.message, 46) || '—') + '</span>' +
        '<span class="branch-arrow" aria-hidden="true">↗</span>' +
      '</a>' +
    '</li>';
  }).join('');
  const fold = '<details class="branch-fold">' +
    '<summary><span>分支活动</span><span class="mono branch-toggle">展开</span></summary>' +
    '<ul class="branch-list">' + rows + '</ul>' +
  '</details>';
  return summary + fold;
}

function githubHTML(github, sync, connected, tasks, paused, owner, workspaceAdmin) {
  if (github) {
    const openPulls = (github.pulls || []).filter((p) => p.state === 'open').length;
    const commits = (github.commits || []).slice(0, 3);
    const running = Boolean(sync && sync.running);
    const stamp = github.syncedAt || github.lastAttemptAt;
    const missingIssues = tasks.filter((t) => !Number(t.issue)).length;
    const realtime = Number(github.webhookId) > 0;
    const defaultBranch = github.defaultBranch || 'main';
    return '<section class="github-block">' +
      '<div class="github-head">' +
        '<span class="field-label mono">GitHub</span>' +
        '<a class="github-repo" href="' + esc(github.url || '#') + '" target="_blank" rel="noopener">' +
          esc(github.fullName || ((github.owner || '') + '/' + (github.repo || ''))) + ' <span aria-hidden="true">↗</span></a>' +
        '<span class="github-meta mono">最近提交 ' + (github.commits || []).length + ' · 打开 PR ' + openPulls + '</span>' +
      '</div>' +
      branchesHTML(github) +
      (commits.length
        ? '<p class="github-section-label mono">默认分支 ' + esc(defaultBranch) + ' · 最近提交</p>' +
          '<ul class="commit-list">' + commits.map((c) => '<li><span class="commit-msg">' + esc(c.message || '') + '</span>' +
            '<span class="commit-meta mono">' + esc(c.sha || '') + '</span></li>').join('') + '</ul>'
        : '<p class="github-section-label mono">默认分支 ' + esc(defaultBranch) + ' · 暂无提交</p>') +
      '<p class="github-auto mono">自动同步 · ' + esc(fmtWhen(stamp) || '等待首次同步') +
        (running ? ' · 同步中…' : '') +
        (realtime ? ' · 实时更新已开启' : '') +
      '</p>' +
      (github.syncError
        ? '<p class="github-warn">同步失败：' + esc(github.syncError) + '（仓库可能已删除或改名）</p>'
        : '') +
      (!realtime && github.webhookError
        ? '<p class="github-warn">实时更新未开启：' + esc(shortError(github.webhookError)) + '（每 1 分钟自动同步）</p>'
        : '') +
      '<p class="github-paused"' + (paused ? '' : ' hidden') + '>有未保存修改，已暂停自动刷新任务</p>' +
      (owner && missingIssues > 0
        ? '<div class="github-actions"><button type="button" class="btn btn--text" data-action="gh-issues">同步任务到 GitHub Issues</button></div>'
        : '') +
      '<div class="github-foot">' +
        '<span class="mono">' + (running ? '同步中…' : '每 1 分钟自动刷新') + '</span>' +
        (owner ? '<button type="button" class="btn btn--text" data-action="gh-sync"' + (running ? ' disabled' : '') + '>' +
          (running ? '同步中…' : '同步') + '</button>' : '') +
      '</div>' +
    '</section>';
  }
  if (connected && workspaceAdmin && owner) {
    return '<section class="github-block">' +
      '<div class="github-line">' +
        '<span class="field-label mono">GitHub</span>' +
        '<span class="github-meta">这个项目还没有仓库</span>' +
        '<label class="gh-public"><input type="checkbox" data-gh-public> 公开</label>' +
        '<button type="button" class="btn btn--text" data-action="gh-create">创建 GitHub 仓库</button>' +
      '</div>' +
    '</section>';
  }
  return '<section class="github-block">' +
    '<div class="github-line">' +
      '<span class="field-label mono">GitHub</span>' +
      '<span class="github-meta">连接 GitHub 才能建仓库</span>' +
      (workspaceAdmin ? '<a class="btn btn--text" href="#/settings">去设置</a>' : '') +
    '</div>' +
  '</section>';
}

function reviewVerdict(value) {
  const text = String(value || '').toLowerCase();
  if (['pass', 'passed', 'ok', 'approved', '通过'].includes(text)) return { label: '通过', tone: 'pass' };
  if (['fail', 'failed', 'needs_fix', 'needs-fix', 'needs_work', 'needs-work', 'changes', 'rework', '需要返修'].includes(text)) return { label: '需要返修', tone: 'fix' };
  return { label: value ? String(value) : '待定', tone: 'neutral' };
}

function findingHTML(finding, extra) {
  const severity = String(finding.severity || '').toLowerCase();
  const severityLabels = {
    blocker: '阻塞', major: '严重', minor: '一般', info: '提示',
    critical: '严重', high: '高', medium: '中', low: '低',
  };
  const severityLabel = severityLabels[severity] || finding.severity || '提示';
  const location = [finding.file, finding.line].filter((v) => v !== undefined && v !== null && v !== '').join(':');
  return '<div class="finding-row' + (extra ? ' finding-extra' : '') + '"' + (extra ? ' hidden' : '') + '>' +
    '<div class="finding-head">' +
      '<span class="finding-severity sev-' + esc(severity || 'info') + '">' + esc(severityLabel) + '</span>' +
      (finding.module ? '<span class="finding-meta mono">' + esc(finding.module) + '</span>' : '') +
      (location ? '<span class="finding-meta mono">' + esc(location) + '</span>' : '') +
    '</div>' +
    (finding.problem ? '<p class="finding-problem">' + esc(finding.problem) + '</p>' : '') +
    (finding.why ? '<p class="finding-detail">为什么：' + esc(finding.why) + '</p>' : '') +
    (finding.suggestion ? '<p class="finding-detail">建议：' + esc(finding.suggestion) + '</p>' : '') +
  '</div>';
}

function reviewStatus(status) {
  if (status === 'approved') return { label: '人工已通过', tone: 'approved' };
  if (status === 'human_review') return { label: '待人工复核', tone: 'pending' };
  if (status === 'merged') return { label: '已合并', tone: 'merged' };
  return { label: 'AI 已审核', tone: 'ai' };
}

function latestReviewForPr(reviews, pr) {
  return reviews.find(r=>r.pr===pr.number)||null;
}

function findingsHTML(review) {
  const findings = Array.isArray(review.findings) ? review.findings : [];
  if (!findings.length) return '<p class="review-empty">' + (review.verdict === 'pass' ? '没有发现问题。' : '报告未列出具体问题。') + '</p>';
  const visible = findings.slice(0, 5);
  const extra = findings.slice(5);
  return '<div class="finding-list">' +
    visible.map((f) => findingHTML(f, false)).join('') +
    extra.map((f) => findingHTML(f, true)).join('') +
  '</div>' +
  (extra.length ? '<button type="button" class="btn btn--text" data-action="more-findings">更多 ' + extra.length + ' 条</button>' : '');
}

function humanReviewHTML(review) {
  if (!review) return '';
  const merged = review.status === 'merged';
  const approved = merged || review.status === 'approved' || Boolean(review.human && review.human.approved);
  const reviewId = esc(review.id);
  let actions = '';
  if (merged) {
    actions = '<span class="review-note">已合并' + (review.mergedAt ? ' · ' + esc(fmtWhen(review.mergedAt)) : '') + '</span>';
  } else if (approved) {
    actions = '<span class="review-note">人工复核已通过' +
      (review.human && review.human.by ? ' · ' + esc(review.human.by) : '') +
      (review.human && review.human.at ? ' · ' + esc(fmtWhen(review.human.at)) : '') + '</span>';
  } else {
    actions = (review.human?.approved===false?'<span class="review-note">负责人已退回</span>':'') +
      '<button type="button" class="btn" data-action="approve-review" data-review="' + reviewId + '">记录复核通过</button>' +
      '<button type="button" class="btn btn--text" data-action="reject-review" data-review="' + reviewId + '">退回</button>';
  }
  if(!merged&&review.pr)actions+='<button type="button" class="btn btn--primary" data-action="merge-review" data-review="' + reviewId + '">发起合并审批</button>';
  const hint = !merged && (review.verdict !== 'pass' || review.stats?.partial)
    ? '<p class="review-hint">' + (review.stats?.partial ? 'AI 仅查看了部分差异。' : '') + '负责人可在检查代码后说明理由并通过。</p>'
    : '';
  return '<div class="review-human-actions">' +
    actions + '</div>' +
    (review.human && review.human.note ? '<p class="review-human-note">复核备注：' + esc(review.human.note) + '</p>' : '') +
    hint;
}

function prReviewHTML(pr, review, related, affected, canReview, busy, staleDesign) {
  const warning=review&&(reviewWarnings[review.freshness]||(!review.commit||!review.baseCommit||
    (pr.headSha&&review.commit!==pr.headSha)||(pr.baseSha&&review.baseCommit!==pr.baseSha)||pr.base&&review.base!==pr.base
    ?'当前代码版本需要重新审核。':''));
  const verdict = review ? reviewVerdict(review.verdict) : null;
  const status = review ? warning?{label:'需重新审核',tone:'warn'}:reviewStatus(review.status) : null;
  return '<article class="pr-card" data-pr="' + Number(pr.number) + '">' +
    '<div class="pr-head">' +
      '<a class="pr-title" href="' + esc(pr.url || '#') + '" target="_blank" rel="noopener">#' + Number(pr.number) + ' ' + esc(pr.title || '未命名 PR') + ' <span aria-hidden="true">↗</span></a>' +
      '<span class="pr-branch mono">' + esc(pr.head || '—') + ' → ' + esc(pr.base || '—') + '</span>' +
      '<details class="pr-checks" data-pr-checks="' + Number(pr.number) + '"><summary>提交检查结果</summary><div data-check-result aria-live="polite"></div></details>' +
      (canReview ? '<button type="button" class="btn" data-action="view-diff" data-pr="' + Number(pr.number) + '">查看代码变更</button>' +
      '<button type="button" class="btn btn--primary" data-action="review-pr" data-pr="' + Number(pr.number) + '"' + (busy||staleDesign ? ' disabled' : '') + '>' +
        (busy ? '审核中…' : warning?'重新 AI 审核':'AI 审核') +
      '</button><button type="button" class="btn btn--text" data-action="close-pr" data-pr="'+Number(pr.number)+'">关闭 PR</button>' : '') +
    '</div>' +
    (related.length ? '<p class="pr-tasks mono">关联任务：' + related.map(esc).join('、') + '</p>' : '') +
    (affected.length?'<p class="review-hint">原交付基线待核对 · '+affected.map(esc).join('、')+'</p>':'')+
    (review
      ? '<div class="pr-review">' +
          '<div class="review-latest-head">' +
            '<span class="review-verdict is-' + verdict.tone + '">' + esc(verdict.label) + '</span>' +
            '<span class="review-status is-' + status.tone + '">' + esc(status.label) + '</span>' +
            '<span class="review-meta mono">' + (review.at ? esc(fmtWhen(review.at)) : '') + '</span>' +
          '</div>' +
          (review.designRevs?'<p class="review-meta">审核基线 · '+Object.entries(review.designRevs).map(([key,rev])=>esc(designNames([key]))+' v'+Number(rev)).join(' · ')+'</p>':'')+
          (review.stats?.omittedWorkItems?'<p class="review-hint">有 '+Number(review.stats.omittedWorkItems)+' 个关联工作项未纳入 AI 审核，请人工核对。</p>':'')+
          (review.summary ? '<p class="review-summary">' + esc(review.summary) + '</p>' : '') +
          findingsHTML(review) +
          (warning?'<p class="review-hint">'+esc(warning)+'</p>':canReview?humanReviewHTML(review):'') +
        '</div>'
      : '<p class="review-empty">还没有 AI 审核。</p>') +
  '</article>';
}

function reviewHTML(data, busy) {
  const github = data.github;
  if (!github) return '';
  const pulls = (Array.isArray(github.pulls) ? github.pulls : []).filter((p) => p && p.state === 'open');
  const reviews = Array.isArray(data.reviews) ? data.reviews : [];
  const delivering=[...new Set(reviews.filter(review=>review.status==='approved'&&review.human?.approved&&review.human.via==='approval'&&
    review.human.approvalId&&!reviews.some(other=>other.pr===review.pr&&other.status==='merged'&&other.commit===review.commit&&other.base===review.base))
    .map(review=>review.pr))];
  const merged=reviews.filter(review=>review.status==='merged'&&review.pr>0&&review.mergeCommit)
    .sort((left,right)=>String(right.mergedAt).localeCompare(String(left.mergedAt))).slice(0,8);
  const githubLink=number=>/^[\w.-]+\/[\w.-]+$/.test(github.fullName||'')?
    '<a href="https://github.com/'+esc(github.fullName)+'/pull/'+Number(number)+'" target="_blank" rel="noopener">PR #'+Number(number)+' ↗</a>':'PR #'+Number(number);
  const canSync=data.access.role==='owner'&&!data.project.archived;
  const tasks = tasksOf(data);
  const items = pulls.map((pr) => {
    const related = tasks.filter(task=>(task.pull?.repo===github.fullName&&task.pull.number===pr.number)||
      (!task.pull&&task.aiRun?.pr===pr.number&&(!task.aiRun.repo||task.aiRun.repo===github.fullName)));
    const review = latestReviewForPr(reviews, pr);
    return prReviewHTML(pr, review, related.map(t=>t.title),related.filter(t=>needsBaselineReview(data,t)).map(t=>t.id),
      data.access.canReview&&!data.project.archived,busy,data.delivery?.stale);
  }).join('');
  return '<section class="review-block">' +
    '<div class="review-head"><span class="field-label mono">拉取请求</span>' +
      '<span class="review-base mono">' + pulls.length + ' 个打开 PR</span></div>' +
    (data.delivery?.stale?'<section class="baseline-notice"><p>开发基线待重新确认。'+
      (designNames(data.baselineChanges)?esc(designNames(data.baselineChanges))+'需要复核。':'')+
      '</p><button type="button" class="btn" data-review-overview>打开智能体工作台</button></section>':'')+
    (pulls.length
      ? '<div class="pr-list">' + items + '</div>'
      : '<p class="review-empty">当前没有打开的 PR。</p>') +
    (delivering.length?'<section class="merge-history"><h3>已批准，合并结果未登记</h3><p>'+
      delivering.map(githubLink).join(' · ')+'</p><p>同步只读取 GitHub。已合并的提交与原审核匹配时，Weft 会补登记结果。</p>'+
      (canSync?'<button class="btn" type="button" data-sync-review-results>同步合并结果</button>':'')+'</section>':'')+
    (merged.length?'<details class="merge-history"><summary>最近合并 · '+merged.length+'</summary><ul>'+merged.map(review=>{
      const observed=data.reviewAudit?.some(entry=>entry.review===review.id&&entry.action==='merge_synced');
      return '<li data-merged-pr="'+Number(review.pr)+'">'+githubLink(review.pr)+' · <code>'+esc(review.mergeCommit.slice(0,12))+'</code>'+
        (review.mergedAt?' · '+esc(fmtWhen(review.mergedAt)):'')+(observed?' · 从 GitHub 同步':'')+'</li>';
    }).join('')+'</ul></details>':'')+
  '</section>';
}

function openDiff(root, project, number) {
  const dialog = document.createElement('dialog');
  dialog.className = 'work-dialog diff-dialog';
  dialog.setAttribute('aria-labelledby', 'pr-diff-title');
  dialog.innerHTML = '<div class="work-compose"><div class="work-compose-head"><h2 id="pr-diff-title">PR #' + number + ' 代码变更</h2>' +
    '<button type="button" class="work-close" aria-label="关闭代码变更">×</button></div><div data-diff-body aria-live="polite"></div></div>';
  const tools = dialog.querySelector('[data-diff-body]');
  const controller = new AbortController();
  let headSha = '';
  let baseSha = '';
  async function load(page) {
    tools.textContent = '正在读取代码差异…';
    try {
      const data = await api('/api/v2/project/review/diff?' + new URLSearchParams({ id: project, pr: number, page }), { signal: controller.signal });
      if (headSha && (data.pr.headSha !== headSha || data.pr.baseSha !== baseSha)) throw new Error('PR 已更新。请关闭后重新打开代码变更。');
      ({ headSha, baseSha } = data.pr);
      const files = data.files.map((file) => {
        const lines = file.patch.split('\n').map((line) => {
          const tone = line[0] === '+' ? 'diff-add' : line[0] === '-' ? 'diff-remove' : line.startsWith('@@') ? 'diff-hunk' : '';
          return '<span' + (tone ? ' class="' + tone + '"' : '') + '>' + esc(line) + '</span>';
        }).join('\n');
        return '<details name="pr-diff-file"><summary><strong>' + esc(file.filename) + '</strong><span>+' + file.additions + ' / −' + file.deletions + '</span></summary>' +
          (file.patch ? '<pre tabindex="0"><code>' + lines + '</code></pre>' : '<p>GitHub 未提供这个文件的文本差异。</p>') +
          (file.truncated ? '<p>仅显示差异前 50,000 字符。</p>' : '') + '</details>';
      }).join('');
      tools.innerHTML = '<p class="review-meta">' + esc(data.pr.head) + ' → ' + esc(data.pr.base) + ' · ' + esc(headSha.slice(0, 12)) + '</p>' +
        '<div class="diff-files">' + (files || '<p>没有代码变更。</p>') + '</div>' +
        ((page > 1 || data.hasNext) ? '<div class="focus-panel-actions">' +
          (page > 1 ? '<button class="btn" type="button" data-diff-prev>上一页</button>' : '') +
          (data.hasNext ? '<button class="btn" type="button" data-diff-next>下一页</button>' : '') + '</div>' : '');
      tools.querySelector('[data-diff-prev]')?.addEventListener('click', () => load(page - 1));
      tools.querySelector('[data-diff-next]')?.addEventListener('click', () => load(page + 1));
    } catch (err) {
      if (!controller.signal.aborted) tools.textContent = err.message;
    }
  }
  root.append(dialog);
  dialog.querySelector('.work-close').addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => { controller.abort(); dialog.remove(); }, { once: true });
  dialog.showModal();
  void load(1);
}

function workspaceStatus(workspace) {
  return ({
    not_initialized: '未启用', synced: '已同步', local_changes: '有本地修改', diverged: '分支已分叉',
    ahead: '本地领先', behind: '有远端更新', error: '同步失败',
  })[workspace?.status] || '待同步';
}

function workspaceHTML(data, owner, busy) {
  const workspace = data.workspace || {};
  const preview = data._preview || { running: false };
  const branchRows = Array.isArray(data.github?.branches) ? data.github.branches : [];
  const branchNames = [...new Set([workspace.branch, data.scaffold?.branch, data.github?.defaultBranch, ...branchRows.map((item) => item.name)].filter(Boolean))];
  const previewBranch = data._previewBranch || data.scaffold?.branch || workspace.branch || data.github?.defaultBranch || 'main';
  const files = Array.isArray(data._workspaceFiles) ? data._workspaceFiles : [];
  const current = data._workspaceFile || null;
  const fileList = files.length
    ? '<div class="workspace-file-list">' + files.map((path) => '<button type="button" class="workspace-file mono' + (current?.path === path ? ' is-active' : '') + '" data-workspace-file="' + esc(path) + '">' + esc(path) + '</button>').join('') + '</div>'
    : '<p class="empty-line">工作区文件会显示在这里。</p>';
  const code = current
    ? '<div class="workspace-code"><div class="workspace-code-path mono">' + esc(current.path) + '</div><pre><code>' + esc(current.content || '') + '</code></pre></div>'
    : '<div class="workspace-code workspace-code--empty"><p>选择文件查看最新工作区内容。</p></div>';
  return '<section class="workspace-block">' +
    '<header class="workspace-head"><div><span class="field-label mono">Weft 工作区</span><p class="workspace-summary">' +
      (workspace.enabled ? esc(workspace.message || workspaceStatus(workspace)) : '关联仓库后，在 Weft 中持续同步并查看代码。') +
    '</p></div>' +
    (workspace.enabled
      ? '<div class="workspace-actions">' +
        (owner ? '<label class="workspace-branch-label"><span class="sr-only">预览分支</span><select data-preview-branch aria-label="预览分支">' + branchNames.map((name) => '<option value="' + esc(name) + '"' + (name === (preview.running ? (preview.branch || workspace.branch || data.github?.defaultBranch || 'main') : previewBranch) ? ' selected' : '') + '>' + esc(name) + '</option>').join('') + '</select></label>' : '') +
        (owner ? '<button type="button" class="btn btn--primary" data-action="preview-' + (preview.running ? 'stop' : 'start') + '"' + (busy ? ' disabled' : '') + '>' + (preview.running ? '停止预览' : '运行预览') + '</button>' : '') +
        '<span class="workspace-state">' + esc(workspaceStatus(workspace)) + '</span>' + (owner ? '<button type="button" class="btn" data-action="workspace-sync"' + (busy ? ' disabled' : '') + '>立即同步</button>' : '') + '</div>'
      : data.github && owner ? '<button type="button" class="btn btn--primary" data-action="workspace-enable"' + (busy ? ' disabled' : '') + '>启用并同步工作区</button>' : '') +
    '</header>' +
    (workspace.enabled ? '<p class="workspace-meta mono">分支 ' + esc(workspace.branch || '—') + ' · 本地领先 ' + Number(workspace.ahead || 0) + ' · 远端领先 ' + Number(workspace.behind || 0) + (workspace.syncedAt ? ' · 同步于 ' + esc(fmtWhen(workspace.syncedAt)) : '') + '</p>' : '') +
    '<div class="workspace-browser">' + fileList + code + '</div>' +
    (preview.running ? '<section class="workspace-preview"><div class="workspace-preview-head"><strong>运行中的页面</strong><span>基于启动预览时的工作区快照</span></div><iframe title="项目页面预览" sandbox="allow-scripts" referrerpolicy="no-referrer" src="' + esc(preview.url) + '"></iframe></section>' : '<p class="workspace-preview-hint">预览会在隔离容器中运行仓库的 npm dev 或 start 脚本。Vite 项目会自动适配代理路径。启动后使用代码快照，重新同步后需重新启动预览。</p>') +
    (workspace.enabled && !files.length && !busy ? '<button type="button" class="btn btn--text" data-action="workspace-files">加载文件</button>' : '') +
  '</section>';
}

export function createProgressStep(ctx) {
  const data = ctx.data();
  const tasks = tasksOf(data);
  const advice = data.progress && data.progress.advice;
  const owner = data.access.role === 'owner';
  const taskEdits = ctx.taskEdits();
  const canEdit = (task) => owner || data.access.editTasks.includes(task.module);
  const editableTasks = tasks.some(canEdit);
  for (const task of tasks) {
    if (canEdit(task) && taskEdits.has(task.id)) Object.assign(task, taskEdits.get(task.id).fields);
  }
  let github = data.github || null;
  let sync = null;
  let lastSyncedAt = github ? github.syncedAt : null;
  let timer = null;
  let refreshing = false;
  let stepRoot = null;
  let noteTimer = null;

  function connected() {
    const settings = ctx.settings ? ctx.settings() : null;
    return Boolean(settings && settings.github && settings.github.connected);
  }

  function cardHTML() {
    return '<div id="github-card">' + githubHTML(github, sync, connected(), tasks, taskEdits.size > 0, owner, ctx.workspaceAdmin()) + '</div>';
  }

  function html() {
    const code = ctx.progressView() === 'code';
    const workspaceView = ctx.progressView() === 'workspace';
    const selector = '<label class="work-filter progress-view"><select data-progress-view aria-label="切换进度视图">' +
      '<option value="tasks"' + (ctx.progressView() === 'tasks' ? ' selected' : '') + '>开发任务</option>' +
      '<option value="workspace"' + (workspaceView ? ' selected' : '') + '>工作区代码</option>' +
      '<option value="code"' + (code ? ' selected' : '') + '>代码审核</option></select></label>';
    if (workspaceView) {
      return '<section class="pane progress-pane"><header class="focus-panel-head"><h2>工作区代码</h2>' + selector + '</header>' +
        workspaceHTML(data, owner, Boolean(ctx.job())) + '</section>';
    }
    if (code) {
      return '<section class="pane progress-pane"><header class="focus-panel-head"><h2>代码审核</h2>' + selector + '</header>' +
        reviewHTML(data, Boolean(ctx.job())) + (github ? '<details class="repository-activity"><summary>仓库活动</summary>' + cardHTML() + '</details>' : cardHTML()) + '</section>';
    }
    const needsModules = !data.framework?.modules?.length;
    const hasPlan = owner && Boolean(data.taskPlanDraft?.tasks?.length);
    const planButton = '<button type="button" class="btn ' + (tasks.length ? 'btn--text' : 'btn--primary') +
      '" data-action="plan-tasks">AI 任务规划</button>';
    const tasksHTML = tasks.length
      ? '<div class="task-list">' + tasks.map((task) => taskRow(task, github, canEdit(task), owner, data.team.members)).join('') + '</div>' +
        (owner ? '<datalist id="task-members">' + data.team.members.map((member) => '<option value="' + esc(member.name) + '"></option>').join('') + '</datalist>' : '') +
        '<p class="empty-line" data-task-no-results hidden>没有符合此状态的任务。</p>' +
        (owner ? '<details class="task-tools"><summary>任务工具</summary>' +
          '<button type="button" class="btn" data-action="advice">AI 下一步建议</button>' +
          (data.team.members.length ? '<button type="button" class="btn" data-action="assign-tasks">AI 分工</button>' : '') + '</details>' : '') +
        adviceHTML(advice)
      : hasPlan ? '' : !owner ? '<p class="empty-line">项目还没有任务。</p>' : '<div class="task-start"><p><strong>还没有任务</strong><br>' +
        (needsModules ? (github ? '先在功能设计里分析仓库或梳理模块，再拆出首批任务。' : '先在功能设计里补充模块，再拆出首批任务。')
          : '根据现有模块生成任务草稿，确认后即可开始跟踪。') + '</p>' +
        (needsModules ? '<button type="button" class="btn btn--primary" data-action="task-framework">前往功能设计</button>' : planButton) + '</div>';
    const taskControls = tasks.length ? '<div class="task-controls">' +
      '<label class="work-filter"><span class="sr-only">筛选任务状态</span><select data-task-filter>' +
      '<option value="all">全部状态</option>' + STATUS.map(({ key, label }) =>
        '<option value="' + key + '">' + label + '</option>').join('') + '</select></label>' +
      (owner && !needsModules && !hasPlan ? planButton : '') + '</div>' : '';
    const taskHead = '<div class="task-head">' +
      '<h2 class="task-section-title">任务</h2>' + taskControls +
    '</div>';
    return '<section class="pane progress-pane">' +
      '<header class="focus-panel-head"><h2>开发任务</h2>' + selector + '</header>' +
      numbersHTML(data) +
      taskHead +
      (owner ? taskPlanPreviewHTML(data, Boolean(ctx.job())) : '') +
      tasksHTML +
      '<p class="task-auto-note" id="task-auto-note" hidden>任务状态已自动更新</p>' +
      (editableTasks
        ? '<div class="pane-footer">' +
            '<button type="button" class="btn btn--primary" data-action="save"' + (taskEdits.size ? '' : ' disabled') + '>保存进度</button>' +
          '</div>'
        : '') +
    '</section>';
  }

  function refreshNumbers() {
    if (!stepRoot) return;
    const c = counts(tasks);
    stepRoot.querySelectorAll('[data-num]').forEach((number) => { number.textContent = c[number.dataset.num]; });
  }

  function filterTasks() {
    const filter = stepRoot?.querySelector('[data-task-filter]');
    if (!filter) return;
    let visible = 0;
    for (const row of stepRoot.querySelectorAll('[data-task]')) {
      row.hidden = filter.value !== 'all' && row.dataset.status !== filter.value && !taskEdits.has(row.dataset.task);
      if (!row.hidden) visible += 1;
    }
    stepRoot.querySelector('[data-task-no-results]').hidden = visible > 0;
  }

  function updateDirtyUI() {
    if (!stepRoot) return;
    const hint = stepRoot.querySelector('.github-paused');
    if (hint) hint.hidden = taskEdits.size === 0;
    const saveBtn = stepRoot.querySelector('[data-action="save"]');
    if (saveBtn) saveBtn.disabled = taskEdits.size === 0;
  }

  function markDirty(task, field) {
    const edit = taskEdits.get(task.id) || { fields: {} };
    edit.fields[field] = task[field];
    taskEdits.set(task.id, edit);
    updateDirtyUI();
  }

  function updateIssueLink(row, task) {
    const url = issueUrl(github, task);
    let link = row.querySelector('.task-issue');
    if (!url) {
      if (link) link.remove();
      return;
    }
    if (!link) {
      link = document.createElement('a');
      link.className = 'task-issue mono';
      link.target = '_blank';
      link.rel = 'noopener';
      const title = row.querySelector('.task-title');
      if (title && title.parentNode) title.parentNode.insertBefore(link, title.nextSibling);
      else return;
    }
    link.href = url;
    link.innerHTML = '#' + Number(task.issue) + ' <span aria-hidden="true">↗</span>';
  }

  function showAutoNote() {
    if (!stepRoot) return;
    const el = stepRoot.querySelector('#task-auto-note');
    if (!el) return;
    el.hidden = false;
    if (noteTimer) clearTimeout(noteTimer);
    noteTimer = setTimeout(() => { if (el) el.hidden = true; }, 10000);
  }

  async function refreshTasksFromServer() {
    if (!stepRoot || !tasks.length) return;
    let res;
    try {
      res = await api('/api/v2/project?id=' + encodeURIComponent(ctx.id));
    } catch {
      return;
    }
    if (!stepRoot?.isConnected) return;
    const freshTasks = res && res.framework && Array.isArray(res.framework.tasks) ? res.framework.tasks : [];
    let statusChanged = false;
    for (const fresh of freshTasks) {
      const row = stepRoot.querySelector('[data-task="' + CSS.escape(String(fresh.id)) + '"]');
      if (!row) continue;
      const local = tasks.find((t) => t.id === fresh.id);
      if (!local) continue;
      const editing = row.contains(document.activeElement);
      if (taskEdits.has(fresh.id) || editing) continue;
      if (local.status !== fresh.status) {
        local.status = fresh.status;
        statusChanged = true;
        row.dataset.status = fresh.status;
        const select = row.querySelector('[data-task-status]');
        if (select) select.value = STATUS.some((s) => s.key === fresh.status) ? fresh.status : 'todo';
        const text = row.querySelector('[data-task-status-text]');
        if (text) text.textContent = STATUS.find((item) => item.key === fresh.status)?.label || '待办';
        const blocker = row.querySelector('[data-task-blocker]');
        if (blocker) {
          const blocked = local.status === 'blocked';
          blocker.hidden = !blocked;
          if (!blocked) blocker.value = fresh.blocker || '';
        }
      }
      if (Number(local.issue) !== Number(fresh.issue)) {
        local.issue = Number(fresh.issue) || 0;
        updateIssueLink(row, local);
      }
    }
    if (statusChanged) {
      refreshNumbers();
      filterTasks();
      showAutoNote();
      updateDirtyUI();
    }
  }

  async function refreshGithubCard() {
    if (refreshing || !github) return;
    refreshing = true;
    try {
      const res = await api('/api/v2/project/github?id=' + encodeURIComponent(ctx.id));
      if (!res || !stepRoot?.isConnected) return;
      const nextGithub = res.github || null;
      const pullsChanged = JSON.stringify(github?.pulls || []) !== JSON.stringify(nextGithub?.pulls || []);
      const nextSyncedAt = nextGithub ? nextGithub.syncedAt : null;
      const syncedChanged = Boolean(nextSyncedAt && nextSyncedAt !== lastSyncedAt);
      github = nextGithub;
      sync = res.sync || null;
      ctx.data().github = github;
      if (syncedChanged) {
        lastSyncedAt = nextSyncedAt;
        await refreshTasksFromServer();
      }
      if (pullsChanged && ctx.progressView() === 'code' && !ctx.job() && !stepRoot.querySelector('dialog[open]')) {
        ctx.repaint();
        return;
      }
      const card = stepRoot?.querySelector('#github-card');
      if (!card) return;
      const oldFold = card.querySelector('.branch-fold');
      const foldOpen = Boolean(oldFold && oldFold.open);
      card.innerHTML = githubHTML(github, sync, connected(), tasks, taskEdits.size > 0, owner, ctx.workspaceAdmin());
      const nextFold = card.querySelector('.branch-fold');
      if (nextFold && foldOpen) nextFold.open = true;
      bindGithubActions(card);
    } catch {
      /* 自动刷新失败保持现有卡片 */
    } finally {
      refreshing = false;
    }
  }

  function stopAutoRefresh() {
    if (timer) { clearInterval(timer); timer = null; }
  }

  function startAutoRefresh() {
    if (timer || !github) return;
    timer = setInterval(() => {
      if (document.visibilityState === 'visible') refreshGithubCard();
    }, 30000);
  }

  function bindGithubActions(root) {
    const ghCreate = root.querySelector('[data-action="gh-create"]');
    if (ghCreate) {
      ghCreate.addEventListener('click', async () => {
        if (ghCreate.disabled) return;
        const isPublic = Boolean(root.querySelector('[data-gh-public]') && root.querySelector('[data-gh-public]').checked);
        ghCreate.disabled = true;
        ghCreate.textContent = '创建中…';
        try {
          const res = await api('/api/v2/project/github/create', {
            method: 'POST',
            body: { project: ctx.id, private: !isPublic },
          });
          if (res && res.github) ctx.data().github = res.github;
          await ctx.refresh();
          showToast('GitHub 仓库已创建');
        } catch (err) {
          ghCreate.disabled = false;
          ghCreate.textContent = '创建 GitHub 仓库';
          showToast('创建失败：' + shortError(err.message), 'bad');
        }
      });
    }
    const ghSync = root.querySelector('[data-action="gh-sync"]');
    if (ghSync) {
      ghSync.addEventListener('click', async () => {
        if (ghSync.disabled) return;
        ghSync.disabled = true;
        ghSync.textContent = '同步中…';
        try {
          const res = await api('/api/v2/project/github/sync', { method: 'POST', body: { project: ctx.id } });
          if (res && res.github) {
            github = res.github;
            ctx.data().github = github;
          }
          await refreshGithubCard();
          const notice=pullSyncNotice(res?.pullSync);
          showToast(notice.message,notice.tone);
        } catch (err) {
          ghSync.disabled = false;
          ghSync.textContent = '同步';
          showToast('同步失败：' + shortError(err.message), 'bad');
          await refreshGithubCard();
        }
      });
    }
    const ghIssues = root.querySelector('[data-action="gh-issues"]');
    if (ghIssues) {
      ghIssues.addEventListener('click', async () => {
        if (ghIssues.disabled) return;
        ghIssues.disabled = true;
        ghIssues.textContent = '创建中…';
        try {
          const res = await api('/api/v2/project/github/issues', { method: 'POST', body: { project: ctx.id } });
          const list = res && Array.isArray(res.tasks) ? res.tasks : [];
          for (const fresh of list) {
            const local = tasks.find((t) => t.id === fresh.id);
            if (!local) continue;
            local.issue = Number(fresh.issue) || 0;
            if (stepRoot) {
              const row = stepRoot.querySelector('[data-task="' + CSS.escape(String(local.id)) + '"]');
              if (row) updateIssueLink(row, local);
            }
          }
          const createdCount = res && Array.isArray(res.created) ? res.created.length : 0;
          showToast('已创建 ' + createdCount + ' 个 issue');
          await refreshGithubCard();
        } catch (err) {
          ghIssues.disabled = false;
          ghIssues.textContent = '同步任务到 GitHub Issues';
          showToast('创建失败：' + shortError(err.message), 'bad');
        }
      });
    }
  }

  function bind(root) {
    stepRoot = root;
    const repositoryCard=root.querySelector('#github-card');
    repositoryCard?.addEventListener('weft:settings',()=>{
      if(github)return;
      repositoryCard.innerHTML=githubHTML(github,sync,connected(),tasks,taskEdits.size>0,owner,ctx.workspaceAdmin());
      bindGithubActions(repositoryCard);
    });
    root.querySelector('[data-progress-view]')?.addEventListener('change', (event) => ctx.setProgressView(event.target.value));
    root.querySelector('[data-action="task-framework"]')?.addEventListener('click', () => ctx.goStep('framework'));
    async function loadWorkspaceFiles(selectedPath = '') {
      try {
        const list = await api('/api/v2/project/workspace/files?id=' + encodeURIComponent(ctx.id));
        data._workspaceFiles = Array.isArray(list.files) ? list.files : [];
        const path = selectedPath || data._workspaceFiles[0] || '';
        data._workspaceFile = path
          ? await api('/api/v2/project/workspace/files?id=' + encodeURIComponent(ctx.id) + '&path=' + encodeURIComponent(path))
          : null;
        ctx.repaint();
      } catch (err) {
        ctx.showError(err);
      }
    }
    if (ctx.progressView() === 'workspace' && data.workspace?.enabled && !Array.isArray(data._workspaceFiles)) {
      void loadWorkspaceFiles();
    }
    if (ctx.progressView() === 'workspace' && data.workspace?.enabled && !data._preview) {
      api('/api/v2/project/workspace/preview?id=' + encodeURIComponent(ctx.id))
        .then((result) => { data._preview = result.preview; ctx.repaint(); })
        .catch(() => { data._preview = { running: false }; });
    }
    root.querySelectorAll('[data-workspace-file]').forEach((button) => {
      button.addEventListener('click', () => { void loadWorkspaceFiles(button.dataset.workspaceFile); });
    });
    root.querySelector('[data-preview-branch]')?.addEventListener('change', (event) => {
      data._previewBranch = event.currentTarget.value;
    });
    async function workspaceAction(action, button) {
      if (!button || button.disabled) return;
      button.disabled = true;
      const label = button.textContent;
      button.textContent = action === 'enable' ? '正在创建工作区…' : '正在同步…';
      try {
        const result = await api(action === 'enable' ? '/api/v2/project/workspace' : '/api/v2/project/workspace/sync', {
          method: 'POST', body: { project: ctx.id },
        });
        data.workspace = result.workspace;
        data._workspaceFiles = undefined;
        await loadWorkspaceFiles();
        showToast(action === 'enable' ? 'Weft 工作区已启用' : '工作区同步完成');
      } catch (err) {
        button.disabled = false;
        button.textContent = label;
        await ctx.refresh().catch(() => {});
        ctx.showError(err);
      }
    }
    root.querySelector('[data-action="workspace-enable"]')?.addEventListener('click', (event) => workspaceAction('enable', event.currentTarget));
    root.querySelector('[data-action="workspace-sync"]')?.addEventListener('click', (event) => workspaceAction('sync', event.currentTarget));
    root.querySelector('[data-action="workspace-files"]')?.addEventListener('click', () => { void loadWorkspaceFiles(); });
    root.querySelectorAll('[data-action="preview-start"], [data-action="preview-stop"]').forEach((button) => {
      button.addEventListener('click', async () => {
        if (button.disabled) return;
        button.disabled = true;
        const starting = button.dataset.action === 'preview-start';
        button.textContent = starting ? '正在准备隔离环境…' : '正在停止…';
        try {
          const result = await api('/api/v2/project/workspace/preview' + (starting ? '' : '?id=' + encodeURIComponent(ctx.id)), {
            method: starting ? 'POST' : 'DELETE',
            body: starting ? { project: ctx.id, branch: data._previewBranch && data._previewBranch !== data.workspace?.branch ? data._previewBranch : '' } : undefined,
            timeout: starting ? 240000 : 25000,
          });
          data._preview = result.preview;
          ctx.repaint();
        } catch (err) {
          button.disabled = false;
          button.textContent = starting ? '运行预览' : '停止预览';
          ctx.showError(err);
        }
      });
    });
    const taskFilter = root.querySelector('[data-task-filter]');
    if (taskFilter) {
      taskFilter.value = ctx.taskFilter();
      if (!taskFilter.value) taskFilter.value = 'all';
      taskFilter.addEventListener('change', () => {
        ctx.setTaskFilter(taskFilter.value);
        filterTasks();
      });
      filterTasks();
    }
    if (ctx.job()) {
      root.querySelectorAll('button, input, select').forEach((el) => { el.disabled = true; });
    }
    root.querySelectorAll('[data-task]').forEach((row) => {
      const id = row.getAttribute('data-task');
      const task = tasks.find((t) => t.id === id);
      const select = row.querySelector('[data-task-status]');
      const blocker = row.querySelector('[data-task-blocker]');
      const assignee = row.querySelector('[data-task-assignee]');
      const branch = row.querySelector('[data-task-branch]');
      if (select && task) {
        select.addEventListener('change', () => {
          task.status = STATUS.some((s) => s.key === select.value) ? select.value : 'todo';
          row.dataset.status = task.status;
          if (blocker) {
            if (task.status === 'blocked') {
              blocker.removeAttribute('hidden');
              blocker.focus();
            } else {
              blocker.setAttribute('hidden', '');
            }
          }
          markDirty(task, 'status');
          refreshNumbers();
        });
      }
      if (blocker && task) {
        blocker.addEventListener('input', () => {
          task.blocker = blocker.value;
          markDirty(task, 'blocker');
        });
      }
      if (assignee && task) {
        assignee.addEventListener('input', () => {
          task.assignee = assignee.value;
          markDirty(task, 'assignee');
        });
      }
      if (branch && task) {
        branch.addEventListener('input', () => {
          task.branch = branch.value;
          markDirty(task, 'branch');
        });
      }
      row.querySelector('[data-task-priority]')?.addEventListener('change', event => {
        task.priority = event.target.value;
        markDirty(task, 'priority');
      });
      row.querySelector('[data-task-acceptance]')?.addEventListener('input', event => {
        task.acceptance = event.target.value.split(/\r?\n/).map(line => line.trim()).filter(Boolean);
        markDirty(task, 'acceptance');
      });
      const aiButton = row.querySelector('[data-action="ai-task"]');
      if (aiButton && task) {
        const instructionField = row.querySelector('[data-task-ai-instruction]');
        const count = row.querySelector('[data-task-ai-count]');
        instructionField?.addEventListener('input', () => {
          const value = instructionField.value.trim();
          if (count) count.textContent = instructionField.value.length + '/4000';
          aiButton.disabled = !value || instructionField.value.length > 4000;
        });
        aiButton.addEventListener('click', async () => {
          const instruction = instructionField?.value.trim() || '';
          if (!instruction) { showToast('请先写下希望 AI 完成的改动', 'error'); instructionField?.focus(); return; }
          if (instruction.length > 4000) { showToast('修改要求不能超过 4000 个字符', 'error'); instructionField?.focus(); return; }
          if (aiButton.disabled) return;
          const branchName = task.branch || data.workspace?.branch || data.github?.defaultBranch || 'main';
          const result = await ctx.runJob({
            label: 'AI 正在实现任务并创建审核 PR',
            start: () => api('/api/v2/project/ai-task', { method: 'POST', body: { project: ctx.id, task: task.id, branch: branchName, instruction } }),
          });
          if (!result) return;
          await ctx.refresh();
          showToast('AI 已创建待审核 PR', 'ok', '#' + (result.aiRun?.pr || ''));
        });
      }
    });

    const assignBtn = root.querySelector('[data-action="assign-tasks"]');
    if (assignBtn) {
      assignBtn.addEventListener('click', async () => {
        if (assignBtn.disabled) return;
        const result = await ctx.runJob({
          label: 'AI 正在分配任务',
          start: () => api('/api/v2/project/assign-tasks', { method: 'POST', body: { project: ctx.id } }),
        });
        if (!result) return;
        await ctx.refresh();
        const n = Array.isArray(result.assignments) ? result.assignments.length : (ctx.data().framework.tasks || []).filter((t) => t.assignee).length;
        showToast('已分配 ' + n + ' 个任务');
      });
    }
    root.querySelectorAll('[data-plan-index]').forEach((row) => {
      const task = ctx.data().taskPlanDraft && ctx.data().taskPlanDraft.tasks[Number(row.getAttribute('data-plan-index'))];
      if (!task) return;
      row.querySelectorAll('[data-plan-field]').forEach((input) => {
        input.addEventListener('input', () => {
          const field = input.getAttribute('data-plan-field');
          task[field] = field === 'estimate' ? Number(input.value) || 0 : input.value;
        });
      });
    });
    const planBtn = root.querySelector('[data-action="plan-tasks"]');
    if (planBtn) {
      planBtn.addEventListener('click', async () => {
        if (planBtn.disabled) return;
        const result = await ctx.runJob({
          label: 'AI 正在规划任务',
          start: () => api('/api/v2/project/plan-tasks', { method: 'POST', body: { project: ctx.id } }),
        });
        if (!result) return;
        ctx.data().taskPlanDraft = result.draft || result;
        ctx.repaint();
      });
    }
    const regeneratePlan = root.querySelector('[data-action="regenerate-plan"]');
    if (regeneratePlan) {
      regeneratePlan.addEventListener('click', async () => {
        if (regeneratePlan.disabled) return;
        const input = root.querySelector('[data-plan-instruction]');
        const instruction = input ? input.value.trim() : '';
        const result = await ctx.runJob({
          label: 'AI 正在调整任务规划',
          start: () => api('/api/v2/project/plan-tasks', { method: 'POST', body: { project: ctx.id, instruction } }),
        });
        if (!result) return;
        ctx.data().taskPlanDraft = result.draft || result;
        ctx.repaint();
      });
    }
    const applyPlan = root.querySelector('[data-action="apply-plan"]');
    if (applyPlan) {
      applyPlan.addEventListener('click', async () => {
        if (applyPlan.disabled) return;
        const draft = ctx.data().taskPlanDraft;
        if (!draft || !Array.isArray(draft.tasks)) return;
        const planned = draft.tasks.filter((task) => String(task.title || '').trim());
        const keptIds = new Set(planned.map((task) => task.id));
        const keptTitles = new Set(planned.map((task) => task.title.trim().toLowerCase()));
        const removed = tasks.filter((task) => !keptIds.has(task.id) && !keptTitles.has(task.title.toLowerCase()));
        if (removed.length && !window.confirm('应用后，当前任务列表会移除 ' + removed.length + ' 项任务。要应用这份草稿吗？')) return;
        applyPlan.disabled = true;
        try {
          await api('/api/v2/project/plan-tasks/apply', { method: 'POST', body: { project: ctx.id, tasks: draft.tasks } });
          showToast('已应用 ' + draft.tasks.length + ' 个任务');
          ctx.data().taskPlanDraft = null;
          await ctx.refresh();
        } catch (err) {
          applyPlan.disabled = false;
          ctx.showError(err);
        }
      });
    }
    const discardPlan = root.querySelector('[data-action="discard-plan"]');
    if (discardPlan) {
      discardPlan.addEventListener('click', async () => {
        if (discardPlan.disabled) return;
        discardPlan.disabled = true;
        try {
          await api('/api/v2/project/plan-tasks/discard', { method: 'POST', body: { project: ctx.id } });
          showToast('已丢弃任务规划草稿');
          ctx.data().taskPlanDraft = null;
          await ctx.refresh();
        } catch (err) {
          discardPlan.disabled = false;
          ctx.showError(err);
        }
      });
    }

    async function saveTasks() {
      if (!taskEdits.size) return;
      const edits = [...taskEdits].map(([id, edit]) => ({ id, ...edit.fields }));
      const next = await api('/api/v2/project/tasks', {
        method: 'POST',
        body: { project: ctx.id, tasks: edits },
      });
      for (const edit of edits) {
        const local = taskEdits.get(edit.id);
        for (const [field, value] of Object.entries(edit)) if (local?.fields[field] === value) delete local.fields[field];
        if (local && !Object.keys(local.fields).length) taskEdits.delete(edit.id);
      }
      return next;
    }

    const saveBtn = root.querySelector('[data-action="save"]');
    if (saveBtn) {
      saveBtn.addEventListener('click', async () => {
        if (saveBtn.disabled) return;
        saveBtn.disabled = true;
        saveBtn.textContent = '保存中…';
        try {
          await saveTasks();
          showToast('进度已保存');
          await ctx.refresh();
        } catch (err) {
          saveBtn.disabled = false;
          saveBtn.textContent = '保存进度';
          ctx.showError(err);
        }
      });
    }

    bindGithubActions(root);
    root.querySelector('[data-sync-review-results]')?.addEventListener('click',async event=>{
      const button=event.currentTarget;
      button.disabled=true;
      button.textContent='正在核对 GitHub…';
      try{
        const result=await api('/api/v2/project/github/sync',{method:'POST',body:{project:ctx.id},signal:ctx.signal});
        await ctx.refresh();
        const notice=pullSyncNotice(result.pullSync);
        showToast(notice.message,notice.tone);
      }catch(error){ctx.showError(error);}
      finally{button.disabled=false;button.textContent='同步合并结果';}
    });
    updateDirtyUI();

    root.querySelectorAll('[data-pr-checks]').forEach(details => {
      const result=details.querySelector('[data-check-result]');
      const pr=Number(details.dataset.prChecks);
      const load=async latest=>{
        result.textContent='正在读取当前 PR 提交的检查结果…';
        try{
          const data=await api('/api/v2/project/review/checks?'+new URLSearchParams({id:ctx.id,pr}),{signal:ctx.signal});
          if(!result.isConnected)return;
          const project=ctx.data();
          const canVerify=owner&&!project.project.archived&&data.prState==='open';
          const canCheck=canVerify&&project.workspace?.enabled;
          const command=latest?.command||(project.scaffold?.pr===pr?project.scaffold.testCommand:tasks.find(t=>t.aiRun?.pr===pr)?.aiRun?.testCommand);
          const githubChecks=data.items.length?'<ul>'+data.items.map(item=>'<li>'+esc(item.name)+' · '+esc(item.conclusion||item.status)+'</li>').join('')+'</ul>':
            '<p>GitHub 暂未报告检查。</p>';
          result.innerHTML='<p>本次 PR 提交 <code>'+esc(data.sha.slice(0,12))+'</code></p>'+
            '<h4>GitHub 检查</h4>'+githubChecks+(data.partial?'<p>仅显示部分结果。</p>':'')+
            '<h4>Weft 隔离检查</h4>'+checkHistoryHTML(data.local||[],ctx.id,owner)+
            (data.assessment?.reasons?.length?'<p>'+esc(data.assessment.reasons.join('。'))+'。</p>':'')+
            (latest&&latest.commit!==data.sha?'<p role="status">刚完成的检查属于此前的提交。请对当前提交重新运行。</p>':'')+
            (data.checking?'<p role="status">此项目已有隔离检查正在运行。</p>':'')+
            (canVerify?'<button type="button" class="btn" data-preview-current-pr>'+
              (canCheck?'在 Web 运行预览此提交':'配置工作区以验证此提交')+'</button>':'')+
            (canCheck?checkFormHTML(command||'npm test'):'');
          result.querySelector('[data-preview-current-pr]')?.addEventListener('click',()=>ctx.openPreview({pr,commit:data.sha,branch:data.branch}));
          if(canCheck)bindCheckForm(result,{project:ctx.id,target:()=>({pr,commit:data.sha}),signal:ctx.signal,refresh:load});
        }catch(e){if(result.isConnected)result.textContent=e.message;}
      };
      details.addEventListener('toggle',()=>{if(details.open&&!result.querySelector('button:disabled'))void load();});
    });
    root.querySelectorAll('[data-action="close-pr"]').forEach(button=>{
      button.onclick=async()=>{
        if(!confirm('关闭 PR #'+button.dataset.pr+'？现有提交会保留。'))return;
        button.disabled=true;
        try{await api('/api/v2/project/review/close',{method:'POST',body:{project:ctx.id,pr:Number(button.dataset.pr)}});await ctx.refresh();}
        catch(e){showToast(e.message,'bad');button.disabled=false;}
      };
    });
    root.querySelectorAll('[data-action="view-diff"]').forEach((button) => {
      button.addEventListener('click', () => openDiff(root, ctx.id, Number(button.dataset.pr)));
    });

    root.querySelector('[data-review-overview]')?.addEventListener('click',ctx.goOverview);
    root.querySelectorAll('[data-action="review-pr"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (btn.disabled) return;
        const pr = Number(btn.getAttribute('data-pr'));
        if (!pr) return;
        const result = await ctx.runJob({
          label: '正在 AI 审核 PR #' + pr,
          start: () => api('/api/v2/project/review', { method: 'POST', body: { project: ctx.id, pr } }),
        });
        if (!result) return;
        await ctx.refresh();
      });
    });
    root.querySelectorAll('[data-action="approve-review"], [data-action="reject-review"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (btn.disabled) return;
        const approved = btn.getAttribute('data-action') === 'approve-review';
        const reviewId = btn.getAttribute('data-review');
        if (!reviewId) return;
        btn.disabled = true;
        try {
          const review = ctx.data().reviews.find((item) => item.id === reviewId);
          let note = '';
          if(approved){
            const checks=review?.pr?await api('/api/v2/project/review/checks?'+new URLSearchParams({id:ctx.id,pr:review.pr})):null;
            if(checks?.assessment?.needsNote||review?.verdict!=='pass'||review?.stats?.partial){
              const reasons=checks?.assessment?.reasons?.join('。');
              note=window.prompt((reasons?reasons+'。\n':'')+'请说明你决定继续合并的理由。')?.trim()||'';
              if(!note)return;
            }
          }
          const body = { project: ctx.id, review: reviewId, approved, note };
          await api('/api/v2/project/review/human', { method: 'POST', body });
          showToast(approved ? '人工复核已通过' : '已退回返修');
          await ctx.refresh();
        } catch (err) {
          ctx.showError(err);
        } finally {
          btn.disabled = false;
        }
      });
    });
    root.querySelectorAll('[data-action="merge-review"]').forEach((btn) => {
      btn.addEventListener('click', async () => {
        if (btn.disabled) return;
        const reviewId = btn.getAttribute('data-review');
        if (!reviewId) return;
        btn.disabled = true;
        try {
          const result=await api('/api/v2/project/review/merge',{method:'POST',body:{project:ctx.id,review:reviewId},signal:ctx.signal});
          if(result.merged){showToast('PR 已合并');await ctx.refresh();}
          else ctx.openApproval(result.approvalId);
        } catch (err) {
          ctx.showError(err);
        } finally {
          btn.disabled = false;
        }
      });
    });
    root.querySelectorAll('[data-action="more-findings"]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const card = btn.closest('.pr-card');
        if (!card) return;
        const extras = [...card.querySelectorAll('.finding-extra')];
        const isHidden = extras.length && extras[0].hasAttribute('hidden');
        extras.forEach((el) => { if (isHidden) el.removeAttribute('hidden'); else el.setAttribute('hidden', ''); });
        btn.textContent = isHidden ? '收起' : ('更多 ' + extras.length + ' 条');
      });
    });

    if (github) {
      const onVisibility = () => {
        if (document.visibilityState === 'visible') {
          refreshGithubCard();
          startAutoRefresh();
        } else {
          stopAutoRefresh();
        }
      };
      document.addEventListener('visibilitychange', onVisibility);
      if (document.visibilityState === 'visible') {
        startAutoRefresh();
        refreshGithubCard();
      }
      ctx.onCleanup(() => {
        stopAutoRefresh();
        if (noteTimer) clearTimeout(noteTimer);
        document.removeEventListener('visibilitychange', onVisibility);
      });
    }

    const adviceBtn = root.querySelector('[data-action="advice"]');
    if (adviceBtn) {
      adviceBtn.addEventListener('click', async () => {
        if (adviceBtn.disabled) return;
        adviceBtn.disabled = true;
        try {
          await saveTasks();
          const result = await ctx.runJob({
            label: 'AI 正在看进度',
            start: () => api('/api/v2/progress/advice', { method: 'POST', body: { project: ctx.id } }),
          });
          if (!result) return;
          const live = ctx.data().progress;
          live.advice = result.advice || live.advice || null;
          ctx.repaint();
        } catch (err) {
          adviceBtn.disabled = false;
          ctx.showError(err);
        }
      });
    }
  }

  return { html, bind };
}

function shortError(message) {
  const text = String(message || '操作失败').replace(/\s+/g, ' ').trim();
  return text.length > 60 ? text.slice(0, 60) + '…' : text;
}
