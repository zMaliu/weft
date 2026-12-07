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
      '<select class="status-select" data-task-status aria-label="状态">' +
        STATUS.map((s) => '<option value="' + s.key + '"' + (s.key === status ? ' selected' : '') + '>' + s.label + '</option>').join('') +
      '</select>' +
    '</div>' +
    '<input class="line-input blocker-input" data-task-blocker placeholder="阻塞原因" value="' + esc(task.blocker || '') + '"' +
      (blocked ? '' : ' hidden') + '>' +
  '</div>';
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

function featureBranches(github) {
  const list = Array.isArray(github && github.branches) ? github.branches : [];
  const base = github && github.defaultBranch;
  return list.filter((b) => b && b.name && b.name !== base);
}

function defaultReviewBranch(github) {
  const list = featureBranches(github);
  const withDate = list.find((b) => b.date);
  return withDate ? withDate.name : (list[0] ? list[0].name : '');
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

function latestReviewHTML(review) {
  if (!review) return '<p class="review-empty">还没有审核记录。</p>';
  const verdict = reviewVerdict(review.verdict);
  const findings = Array.isArray(review.findings) ? review.findings : [];
  const visible = findings.slice(0, 5);
  const extra = findings.slice(5);
  return '<div class="review-latest">' +
    '<div class="review-latest-head">' +
      '<span class="review-verdict is-' + verdict.tone + '">' + esc(verdict.label) + '</span>' +
      '<span class="review-meta mono">' + esc(review.branch || '') +
        (review.at ? ' · ' + esc(fmtWhen(review.at)) : '') + '</span>' +
    '</div>' +
    (review.summary ? '<p class="review-summary">' + esc(review.summary) + '</p>' : '') +
    (findings.length
      ? '<div class="finding-list">' + visible.map((f) => findingHTML(f, false)).join('') + extra.map((f) => findingHTML(f, true)).join('') + '</div>' +
        (extra.length ? '<button type="button" class="btn btn--text" data-action="more-findings">更多 ' + extra.length + ' 条</button>' : '')
      : '<p class="review-empty">没有发现问题。</p>') +
  '</div>';
}

function reviewHistoryHTML(reviews) {
  if (!Array.isArray(reviews) || reviews.length < 1) return '';
  return '<details class="review-history">' +
    '<summary><span>历史审核</span><span class="mono">' + reviews.length + '</span></summary>' +
    '<ul class="review-history-list">' + reviews.map((review) => {
      const verdict = reviewVerdict(review.verdict);
      return '<li><span class="mono">' + esc(fmtWhen(review.at) || '—') + '</span>' +
        '<span class="mono">' + esc(review.branch || '—') + '</span>' +
        '<span class="review-verdict is-' + verdict.tone + '">' + esc(verdict.label) + '</span></li>';
    }).join('') + '</ul>' +
  '</details>';
}

function reviewHTML(data, busy, selectedBranch) {
  const github = data.github;
  if (!github) return '';
  const base = github.defaultBranch || 'main';
  const branches = featureBranches(github);
  const reviews = (Array.isArray(data.reviews) ? data.reviews : []).slice().sort((a, b) => String(b.at || '').localeCompare(String(a.at || '')));
  const latest = reviews[0] || null;
  const selected = branches.some((b) => b.name === selectedBranch) ? selectedBranch : defaultReviewBranch(github);
  const controls = branches.length
    ? '<div class="review-controls">' +
        '<label class="review-branch"><span class="field-label mono">对比分支</span>' +
          '<select class="line-select" id="review-branch"' + (busy ? ' disabled' : '') + '>' +
            branches.map((b) => '<option value="' + esc(b.name) + '"' + (b.name === selected ? ' selected' : '') + '>' + esc(b.name) + '</option>').join('') +
          '</select>' +
        '</label>' +
        '<button type="button" class="btn btn--text" data-action="review"' + (busy ? ' disabled' : '') + '>' +
          (busy ? '审核中…' : '审核代码差异') +
        '</button>' +
      '</div>'
    : '<p class="review-empty">没有可审核的 feature 分支</p>';
  return '<section class="review-block">' +
    '<div class="review-head"><span class="field-label mono">代码审核</span>' +
      '<span class="review-base mono">基线 ' + esc(base) + '</span></div>' +
    controls +
    latestReviewHTML(latest) +
    reviewHistoryHTML(reviews) +
  '</section>';
}

export function createProgressStep(ctx) {
  const data = ctx.data();
  const tasks = tasksOf(data);
  const advice = data.progress && data.progress.advice;
  let selectedReviewBranch = defaultReviewBranch(data.github);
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
    return '<section class="pane progress-pane">' +
      numbersHTML(data) +
      tasksHTML +
      cardHTML() +
      reviewHTML(data, Boolean(ctx.job() && String(ctx.job().label || '').indexOf('审核') >= 0), selectedReviewBranch) +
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
    });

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

    const reviewSelect = root.querySelector('#review-branch');
    if (reviewSelect) {
      reviewSelect.addEventListener('change', () => { selectedReviewBranch = reviewSelect.value; });
    }
    const reviewBtn = root.querySelector('[data-action="review"]');
    if (reviewBtn) {
      reviewBtn.addEventListener('click', async () => {
        if (reviewBtn.disabled) return;
        const branch = reviewSelect ? reviewSelect.value : selectedReviewBranch;
        if (!branch) return;
        const result = await ctx.runJob({
          label: '正在审核代码差异',
          start: () => api('/api/v2/project/review', {
            method: 'POST',
            body: { project: ctx.id, branch, base: (ctx.data().github && ctx.data().github.defaultBranch) || 'main' },
          }),
        });
        if (!result) return;
        await ctx.refresh();
      });
    }
    const moreFindings = root.querySelector('[data-action="more-findings"]');
    if (moreFindings) {
      moreFindings.addEventListener('click', () => {
        const extras = [...root.querySelectorAll('.finding-extra')];
        const isHidden = extras.length && extras[0].hasAttribute('hidden');
        extras.forEach((el) => { if (isHidden) el.removeAttribute('hidden'); else el.setAttribute('hidden', ''); });
        moreFindings.textContent = isHidden ? '收起' : ('更多 ' + extras.length + ' 条');
      });
    }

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
