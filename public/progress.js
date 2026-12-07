// v6.2 进度步骤：任务 × GitHub Issues、自动同步卡片、任务状态静默更新。
import { api, esc, fmtWhen, showToast } from './lib.js';

const STATUS = [
  { key: 'todo', label: '待办' },
  { key: 'doing', label: '进行中' },
  { key: 'blocked', label: '阻塞' },
  { key: 'done', label: '完成' },
];

function tasksOf(data) {
  return (data.framework && Array.isArray(data.framework.tasks)) ? data.framework.tasks : [];
}

function counts(tasks) {
  return {
    total: tasks.length,
    doing: tasks.filter((t) => t.status === 'doing').length,
    blocked: tasks.filter((t) => t.status === 'blocked').length,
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

function taskRow(task, github) {
  const status = STATUS.some((s) => s.key === task.status) ? task.status : 'todo';
  const blocked = status === 'blocked';
  return '<div class="task-row" data-task="' + esc(task.id) + '">' +
    '<div class="task-main">' +
      '<span class="task-title-wrap">' +
        '<span class="task-title">' + esc(task.title || '未命名任务') + '</span>' +
        issueLinkHTML(github, task) +
      '</span>' +
      '<input class="line-input task-assignee" data-task-assignee placeholder="负责人" value="' + esc(task.assignee || '') + '">' +
      '<input class="line-input task-branch" data-task-branch placeholder="feat/order-create" value="' + esc(task.branch || '') + '">' +
      '<select class="status-select" data-task-status aria-label="状态">' +
        STATUS.map((s) => '<option value="' + s.key + '"' + (s.key === status ? ' selected' : '') + '>' + s.label + '</option>').join('') +
      '</select>' +
    '</div>' +
    '<input class="line-input blocker-input" data-task-blocker placeholder="阻塞原因" value="' + esc(task.blocker || '') + '"' +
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
        '<input class="line-input plan-branch" data-plan-field="branch" value="' + esc(task.branch || '') + '" placeholder="分支"' + disabled + '>' +
        '<select class="line-select plan-estimate" data-plan-field="estimate"' + disabled + '>' +
          [1, 2, 3, 5, 8, 13].map((n) => '<option value="' + n + '"' + (Number(task.estimate) === n ? ' selected' : '') + '>' + n + ' 点</option>').join('') +
        '</select>' +
      '</div>').join('') + '</div>' +
    '<input class="line-input task-plan-instruction" data-plan-instruction placeholder="让 AI 调整：说明调整方向（可选）"' + (busy ? ' disabled' : '') + '>' +
    '<div class="task-plan-actions">' +
      '<button type="button" class="btn btn--text" data-action="apply-plan"' + (busy ? ' disabled' : '') + '>应用</button>' +
      '<button type="button" class="btn btn--text" data-action="discard-plan"' + (busy ? ' disabled' : '') + '>丢弃</button>' +
      '<button type="button" class="btn btn--text" data-action="regenerate-plan"' + (busy ? ' disabled' : '') + '>让 AI 调整</button>' +
    '</div>' +
  '</section>';
}

function splitModules(value) {
  return String(value || '').split(/[，,]/).map((v) => v.trim()).filter(Boolean);
}

function teamHTML(data, open) {
  const members = data.team && Array.isArray(data.team.members) ? data.team.members : [];
  return '<details class="team-panel"' + (open ? ' open' : '') + '>' +
    '<summary><span class="field-label mono">团队</span>' +
      '<span class="team-count mono">' + members.length + ' 人</span></summary>' +
    '<div class="team-body">' +
      '<label class="team-description"><span class="field-label mono">团队成员说明</span>' +
        '<textarea class="line-input team-description-input" rows="3" data-team-description placeholder="写下所有成员与职能，AI 分工/任务规划会参考">' + esc(data.team && data.team.description || '') + '</textarea>' +
      '</label>' +
      '<div class="team-selects">' +
        '<label class="team-reviewer"><span class="field-label mono">项目负责人</span>' +
          '<select class="line-select" data-team-owner>' +
            '<option value=""' + (!(data.team && data.team.owner) ? ' selected' : '') + '>未指定</option>' +
            members.map((m) => '<option value="' + esc(m.name) + '"' + (data.team && data.team.owner === m.name ? ' selected' : '') + '>' + esc(m.name) + '</option>').join('') +
          '</select>' +
        '</label>' +
        '<label class="team-reviewer"><span class="field-label mono">人工复核员</span>' +
          '<select class="line-select" data-team-reviewer>' +
            '<option value=""' + (!(data.team && data.team.reviewer) ? ' selected' : '') + '>未指定</option>' +
            members.map((m) => '<option value="' + esc(m.name) + '"' + (data.team && data.team.reviewer === m.name ? ' selected' : '') + '>' + esc(m.name) + '</option>').join('') +
          '</select>' +
        '</label>' +
      '</div>' +
      '<p class="team-leads mono">负责人：' + esc((data.team && data.team.owner) || '未指定') + ' · 复核员：' + esc((data.team && data.team.reviewer) || '未指定') + '</p>' +
      '<p class="team-permission-note mono">只有项目负责人使用 Weft 管理 AI 与框架；普通成员只通过 GitHub PR 参与。</p>' +
      (members.length
        ? '<div class="team-list">' + members.map((member, index) =>
            '<div class="team-row" data-team-index="' + index + '">' +
              '<input class="line-input team-name" data-team-name placeholder="姓名" value="' + esc(member.name || '') + '">' +
              '<input class="line-input team-role" data-team-role placeholder="角色 / 擅长模块" value="' + esc(member.role || '') + '">' +
              '<input class="line-input team-modules" data-team-modules placeholder="负责模块（可选）" value="' + esc((member.modules || []).join('，')) + '">' +
              '<button type="button" class="btn btn--text btn--danger" data-delete-member>删除</button>' +
            '</div>').join('') + '</div>'
        : '<p class="empty-line">还没有成员。</p>') +
      '<button type="button" class="btn btn--text add-row" data-add-member>＋ 添加成员</button>' +
      '<div class="team-actions">' +
        '<button type="button" class="btn btn--text" data-action="save-team">保存团队</button>' +
        '<button type="button" class="btn btn--text" data-action="assign-tasks">AI 分工</button>' +
      '</div>' +
    '</div>' +
  '</details>';
}

function numbersHTML(data) {
  const tasks = tasksOf(data);
  const c = data.stats && typeof data.stats.tasks === 'number'
    ? { total: data.stats.tasks, doing: data.stats.doing, blocked: data.stats.blocked }
    : counts(tasks);
  return '<div class="numbers">' +
    '<div class="number"><b data-num="total">' + c.total + '</b><span class="mono">总数</span></div>' +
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

function githubHTML(github, sync, connected, tasks, paused) {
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
      (missingIssues > 0
        ? '<div class="github-actions"><button type="button" class="btn btn--text" data-action="gh-issues">同步任务到 GitHub Issues</button></div>'
        : '') +
      '<div class="github-foot">' +
        '<span class="mono">' + (running ? '同步中…' : '每 1 分钟自动刷新') + '</span>' +
        '<button type="button" class="btn btn--text" data-action="gh-sync"' + (running ? ' disabled' : '') + '>' +
          (running ? '同步中…' : '同步') + '</button>' +
      '</div>' +
    '</section>';
  }
  if (connected) {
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
      '<a class="btn btn--text" href="#/settings">去设置</a>' +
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
  return reviews.filter((r) => Number(r.pr) === Number(pr.number) || (!r.pr && pr.head && r.branch === pr.head))
    .sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')))[0] || null;
}

function findingsHTML(review) {
  const findings = Array.isArray(review.findings) ? review.findings : [];
  if (!findings.length) return '<p class="review-empty">没有发现问题。</p>';
  const visible = findings.slice(0, 5);
  const extra = findings.slice(5);
  return '<div class="finding-list">' +
    visible.map((f) => findingHTML(f, false)).join('') +
    extra.map((f) => findingHTML(f, true)).join('') +
  '</div>' +
  (extra.length ? '<button type="button" class="btn btn--text" data-action="more-findings">更多 ' + extra.length + ' 条</button>' : '');
}

function humanReviewHTML(review, reviewer) {
  if (!review) return '';
  const verdict = reviewVerdict(review.verdict);
  const aiPass = verdict.tone === 'pass';
  const merged = review.status === 'merged';
  const approved = merged || review.status === 'approved' || Boolean(review.human && review.human.approved);
  const reviewId = esc(review.id);
  let actions = '';
  if (merged) {
    actions = '<span class="review-note">已合并' + (review.mergedAt ? ' · ' + esc(fmtWhen(review.mergedAt)) : '') + '</span>';
  } else if (approved) {
    actions = '<span class="review-note">人工复核已通过' +
      (review.human && review.human.by ? ' · ' + esc(review.human.by) : '') +
      (review.human && review.human.at ? ' · ' + esc(fmtWhen(review.human.at)) : '') + '</span>' +
      '<button type="button" class="btn btn--text" data-action="merge-review" data-review="' + reviewId + '" title="使用 merge commit 合并">合并到 ' + esc(review.base || 'main') + '（merge commit）</button>';
  } else {
    actions = '<button type="button" class="btn btn--text" data-action="approve-review" data-review="' + reviewId + '"' + (aiPass ? '' : ' disabled title="AI 审核未通过"') + '>复核通过</button>' +
      '<button type="button" class="btn btn--text" data-action="reject-review" data-review="' + reviewId + '">退回</button>';
  }
  const hint = !merged && !aiPass
    ? '<p class="review-hint">AI 审核未通过，需先返修并重新审核后才能人工复核通过。</p>'
    : '';
  return '<div class="review-human-actions">' +
    (reviewer ? '<span class="reviewer-label mono">复核员：' + esc(reviewer) + '</span>' : '') +
    actions + '</div>' +
    (review.human && review.human.note ? '<p class="review-human-note">复核备注：' + esc(review.human.note) + '</p>' : '') +
    hint;
}

function prReviewHTML(pr, review, related, reviewer, busy) {
  const verdict = review ? reviewVerdict(review.verdict) : null;
  const status = review ? reviewStatus(review.status) : null;
  return '<article class="pr-card" data-pr="' + Number(pr.number) + '">' +
    '<div class="pr-head">' +
      '<a class="pr-title" href="' + esc(pr.url || '#') + '" target="_blank" rel="noopener">#' + Number(pr.number) + ' ' + esc(pr.title || '未命名 PR') + ' <span aria-hidden="true">↗</span></a>' +
      '<span class="pr-branch mono">' + esc(pr.head || '—') + ' → ' + esc(pr.base || '—') + '</span>' +
      '<button type="button" class="btn btn--text" data-action="review-pr" data-pr="' + Number(pr.number) + '"' + (busy ? ' disabled' : '') + '>' +
        (busy ? '审核中…' : 'AI 审核') +
      '</button>' +
    '</div>' +
    (related.length ? '<p class="pr-tasks mono">关联任务：' + related.map(esc).join('、') + '</p>' : '') +
    (review
      ? '<div class="pr-review">' +
          '<div class="review-latest-head">' +
            '<span class="review-verdict is-' + verdict.tone + '">' + esc(verdict.label) + '</span>' +
            '<span class="review-status is-' + status.tone + '">' + esc(status.label) + '</span>' +
            '<span class="review-meta mono">' + (review.at ? esc(fmtWhen(review.at)) : '') + '</span>' +
          '</div>' +
          (review.summary ? '<p class="review-summary">' + esc(review.summary) + '</p>' : '') +
          findingsHTML(review) +
          humanReviewHTML(review, reviewer) +
        '</div>'
      : '<p class="review-empty">还没有 AI 审核。</p>') +
  '</article>';
}

function reviewHTML(data, busy) {
  const github = data.github;
  if (!github) return '';
  const pulls = (Array.isArray(github.pulls) ? github.pulls : []).filter((p) => p && p.state === 'open');
  const reviews = Array.isArray(data.reviews) ? data.reviews : [];
  const tasks = tasksOf(data);
  const reviewer = (data.team && data.team.reviewer) || '';
  const items = pulls.map((pr) => {
    const related = tasks.filter((task) => task.branch && pr.head && task.branch === pr.head).map((task) => task.title);
    const review = latestReviewForPr(reviews, pr);
    return prReviewHTML(pr, review, related, reviewer, busy);
  }).join('');
  return '<section class="review-block">' +
    '<div class="review-head"><span class="field-label mono">代码审核</span>' +
      '<span class="review-base mono">' + pulls.length + ' 个打开 PR</span></div>' +
    (pulls.length
      ? '<div class="pr-list">' + items + '</div>'
      : '<p class="review-empty">成员推送 feature 分支后在这里提 PR。</p>') +
  '</section>';
}

export function createProgressStep(ctx) {
  const data = ctx.data();
  const tasks = tasksOf(data);
  const advice = data.progress && data.progress.advice;
  if (!data.team) data.team = { members: [], updatedAt: null };
  if (!Array.isArray(data.team.members)) data.team.members = [];
  if (typeof data.team.description !== 'string') data.team.description = '';
  if (typeof data.team.reviewer !== 'string') data.team.reviewer = '';
  if (typeof data.team.owner !== 'string') data.team.owner = '';
  if (data.team.reviewer && !data.team.members.some((m) => m.name === data.team.reviewer)) data.team.reviewer = '';
  if (data.team.owner && !data.team.members.some((m) => m.name === data.team.owner)) data.team.owner = '';
  const team = data.team;
  let teamOpen = Boolean(data._teamOpen);
  const dirtyTaskIds = new Set();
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
    return '<div id="github-card">' + githubHTML(github, sync, connected(), tasks, dirtyTaskIds.size > 0) + '</div>';
  }

  function html() {
    const tasksHTML = tasks.length
      ? '<div class="task-list">' + tasks.map((task) => taskRow(task, github)).join('') + '</div>' +
        '<div class="pane-actions">' +
          '<button type="button" class="btn btn--primary" data-action="advice">AI 下一步建议</button>' +
        '</div>' +
        adviceHTML(advice)
      : '<p class="empty-line">框架里还没有任务。</p>';
    const taskHead = '<div class="task-head">' +
      '<span class="task-section-title">任务</span>' +
      '<button type="button" class="btn btn--text" data-action="plan-tasks"' + (ctx.job() ? ' disabled' : '') + '>AI 任务规划</button>' +
    '</div>';
    return '<section class="pane progress-pane">' +
      numbersHTML(data) +
      teamHTML(data, teamOpen) +
      taskHead +
      taskPlanPreviewHTML(data, Boolean(ctx.job() && String(ctx.job().label || '').indexOf('规划') >= 0)) +
      tasksHTML +
      cardHTML() +
      reviewHTML(data, Boolean(ctx.job() && String(ctx.job().label || '').indexOf('审核') >= 0)) +
      '<p class="task-auto-note" id="task-auto-note" hidden>任务状态已自动更新</p>' +
      (tasks.length
        ? '<div class="pane-footer">' +
            '<button type="button" class="btn btn--text" data-action="save"' + (dirtyTaskIds.size ? '' : ' disabled') + '>保存进度</button>' +
          '</div>'
        : '') +
    '</section>';
  }

  function refreshNumbers() {
    if (!stepRoot) return;
    const c = counts(tasks);
    const totalEl = stepRoot.querySelector('[data-num="total"]');
    const doingEl = stepRoot.querySelector('[data-num="doing"]');
    const blockedEl = stepRoot.querySelector('[data-num="blocked"]');
    if (totalEl) totalEl.textContent = c.total;
    if (doingEl) doingEl.textContent = c.doing;
    if (blockedEl) blockedEl.textContent = c.blocked;
  }

  function updateDirtyUI() {
    if (!stepRoot) return;
    const hint = stepRoot.querySelector('.github-paused');
    if (hint) hint.hidden = dirtyTaskIds.size === 0;
    const saveBtn = stepRoot.querySelector('[data-action="save"]');
    if (saveBtn) saveBtn.disabled = dirtyTaskIds.size === 0;
  }

  function markDirty(taskId) {
    dirtyTaskIds.add(taskId);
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
    const freshTasks = res && res.framework && Array.isArray(res.framework.tasks) ? res.framework.tasks : [];
    let statusChanged = false;
    for (const fresh of freshTasks) {
      const row = stepRoot.querySelector('[data-task="' + CSS.escape(String(fresh.id)) + '"]');
      if (!row) continue;
      const local = tasks.find((t) => t.id === fresh.id);
      if (!local) continue;
      const editing = row.contains(document.activeElement);
      if (dirtyTaskIds.has(fresh.id) || editing) continue;
      if (local.status !== fresh.status) {
        local.status = fresh.status;
        statusChanged = true;
        const select = row.querySelector('[data-task-status]');
        if (select) select.value = STATUS.some((s) => s.key === fresh.status) ? fresh.status : 'todo';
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
      showAutoNote();
      updateDirtyUI();
    }
  }

  async function refreshGithubCard() {
    if (refreshing || !github) return;
    refreshing = true;
    try {
      const res = await api('/api/v2/project/github?id=' + encodeURIComponent(ctx.id));
      if (!res) return;
      const nextGithub = res.github || null;
      const nextSyncedAt = nextGithub ? nextGithub.syncedAt : null;
      const syncedChanged = Boolean(nextSyncedAt && nextSyncedAt !== lastSyncedAt);
      github = nextGithub;
      sync = res.sync || null;
      ctx.data().github = github;
      if (syncedChanged) {
        lastSyncedAt = nextSyncedAt;
        await refreshTasksFromServer();
      }
      const card = stepRoot ? stepRoot.querySelector('#github-card') : document.getElementById('github-card');
      if (!card) return;
      const oldFold = card.querySelector('.branch-fold');
      const foldOpen = Boolean(oldFold && oldFold.open);
      card.innerHTML = githubHTML(github, sync, connected(), tasks, dirtyTaskIds.size > 0);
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
          showToast('GitHub 已同步');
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
          if (blocker) {
            if (task.status === 'blocked') {
              blocker.removeAttribute('hidden');
              blocker.focus();
            } else {
              blocker.setAttribute('hidden', '');
            }
          }
          markDirty(task.id);
          refreshNumbers();
        });
      }
      if (blocker && task) {
        blocker.addEventListener('input', () => {
          task.blocker = blocker.value;
          markDirty(task.id);
        });
      }
      if (assignee && task) {
        assignee.addEventListener('input', () => {
          task.assignee = assignee.value;
          markDirty(task.id);
        });
      }
      if (branch && task) {
        branch.addEventListener('input', () => {
          task.branch = branch.value;
          markDirty(task.id);
        });
      }
    });

    const teamPanel = root.querySelector('.team-panel');
    if (teamPanel) {
      teamPanel.addEventListener('toggle', () => { teamOpen = teamPanel.open; data._teamOpen = teamOpen; });
    }
    const teamDescription = root.querySelector('[data-team-description]');
    if (teamDescription) teamDescription.addEventListener('input', () => { team.description = teamDescription.value; });
    const teamOwner = root.querySelector('[data-team-owner]');
    if (teamOwner) teamOwner.addEventListener('change', () => { team.owner = teamOwner.value; });
    const teamReviewer = root.querySelector('[data-team-reviewer]');
    if (teamReviewer) teamReviewer.addEventListener('change', () => { team.reviewer = teamReviewer.value; });
    root.querySelectorAll('.team-row').forEach((row) => {
      const index = Number(row.getAttribute('data-team-index'));
      const member = team.members[index];
      if (!member) return;
      const nameInput = row.querySelector('[data-team-name]');
      const roleInput = row.querySelector('[data-team-role]');
      const modulesInput = row.querySelector('[data-team-modules]');
      if (nameInput) nameInput.addEventListener('input', () => { member.name = nameInput.value; });
      if (roleInput) roleInput.addEventListener('input', () => { member.role = roleInput.value; });
      if (modulesInput) modulesInput.addEventListener('input', () => { member.modules = splitModules(modulesInput.value); });
    });
    const addMember = root.querySelector('[data-add-member]');
    if (addMember) {
      addMember.addEventListener('click', () => {
        team.members.push({ name: '', role: '', modules: [] });
        teamOpen = true;
        data._teamOpen = true;
        ctx.repaint();
      });
    }
    root.querySelectorAll('[data-delete-member]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = btn.closest('.team-row');
        if (!row) return;
        const index = Number(row.getAttribute('data-team-index'));
        const removed = team.members[index];
        team.members.splice(index, 1);
        if (removed && removed.name === team.reviewer) team.reviewer = '';
        if (removed && removed.name === team.owner) team.owner = '';
        teamOpen = true;
        data._teamOpen = true;
        ctx.repaint();
      });
    });
    const saveTeamBtn = root.querySelector('[data-action="save-team"]');
    if (saveTeamBtn) {
      saveTeamBtn.addEventListener('click', async () => {
        if (saveTeamBtn.disabled) return;
        saveTeamBtn.disabled = true;
        try {
          const members = team.members.map((m) => ({ name: String(m.name || '').trim(), role: String(m.role || '').trim(), modules: m.modules || [] })).filter((m) => m.name);
          const description = String(team.description || '').trim();
          const reviewer = String(team.reviewer || '').trim();
          const owner = String(team.owner || '').trim();
          const res = await api('/api/v2/project/team', { method: 'POST', body: { project: ctx.id, members, description, reviewer, owner } });
          showToast('团队已保存');
          ctx.data().team = (res && res.team) || { members, description, reviewer, owner, updatedAt: new Date().toISOString() };
          data._teamOpen = true;
          ctx.repaint();
        } catch (err) {
          saveTeamBtn.disabled = false;
          ctx.showError(err);
        }
      });
    }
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
      return api('/api/v2/progress/save', {
        method: 'POST',
        body: { project: ctx.id, tasks: ctx.data().framework.tasks || [] },
      });
    }

    const saveBtn = root.querySelector('[data-action="save"]');
    if (saveBtn) {
      saveBtn.addEventListener('click', async () => {
        if (saveBtn.disabled) return;
        saveBtn.disabled = true;
        saveBtn.textContent = '保存中…';
        try {
          await saveTasks();
          dirtyTaskIds.clear();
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
    updateDirtyUI();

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
          const reviewer = (ctx.data().team && ctx.data().team.reviewer) || '';
          const body = { project: ctx.id, review: reviewId, approved };
          if (reviewer) body.by = reviewer;
          await api('/api/v2/project/review/human', { method: 'POST', body });
          showToast(approved ? '人工复核已通过' : '已退回返修');
          await ctx.refresh();
        } catch (err) {
          btn.disabled = false;
          ctx.showError(err);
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
          await api('/api/v2/project/review/merge', { method: 'POST', body: { project: ctx.id, review: reviewId } });
          showToast('已合并到 main');
          await ctx.refresh();
        } catch (err) {
          btn.disabled = false;
          ctx.showError(err);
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
