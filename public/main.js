// v5 主工作区：一句想法新建项目；项目列表只保留名称 / 当前步骤 / 时间。
import { api, esc, fmtWhen, normalizeStep, stepMeta, skeleton, emptyLine, errorLine, showToast } from './lib.js';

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

function githubLine(project) {
  const github = project.github;
  if (!github) return '';
  if (github.syncError) {
    return '<span class="project-github is-error mono">同步失败：' + esc(shortText(github.syncError)) + '</span>';
  }
  const commitDate = github.lastCommit && github.lastCommit.date ? new Date(github.lastCommit.date).getTime() : 0;
  const branchDate = github.latestBranch && github.latestBranch.date ? new Date(github.latestBranch.date).getTime() : 0;
  const latest = Math.max(commitDate || 0, branchDate || 0);
  const pushWhen = latest ? relativeTime(new Date(latest).toISOString()) : '暂无';
  const syncWhen = github.syncedAt ? relativeTime(github.syncedAt) : '尚未同步';
  const realtime = Number(github.webhookId) > 0;
  return '<span class="project-github mono">' +
    '最近推送 ' + esc(pushWhen) + ' · 同步于 ' + esc(syncWhen) +
    '<span class="project-github-tag">' + (realtime ? '实时' : '轮询') + '</span>' +
  '</span>';
}

function shortText(value) {
  const text = String(value || '同步失败').replace(/\s+/g, ' ').trim();
  return text.length > 36 ? text.slice(0, 36) + '…' : text;
}

function projectRow(project) {
  const step = normalizeStep(project.step);
  return '<a class="project-row" href="#/p/' + encodeURIComponent(project.id) + '">' +
    '<span class="project-main">' +
      '<span class="project-name">' + esc(project.name || project.idea || '未命名项目') + '</span>' +
      githubLine(project) +
    '</span>' +
    '<span class="project-step mono">' + esc(stepMeta(step).label) + '</span>' +
    '<span class="project-time mono">' + esc(fmtWhen(project.updatedAt)) + '</span>' +
  '</a>';
}

export async function mountMain(root, ctx) {
  root.innerHTML = '<div class="view workspace">' +
    '<section class="capture">' +
      '<form class="start-form" id="main-form" novalidate>' +
        '<label class="idea-field"><span class="sr-only">一句想法</span>' +
          '<textarea id="idea" class="idea-input" rows="2" maxlength="600" placeholder="一句想法" required></textarea>' +
        '</label>' +
        '<div class="start-row">' +
          '<label class="name-field"><span class="sr-only">项目名（可选）</span>' +
            '<input id="name" class="name-input" maxlength="40" placeholder="名字（可选）">' +
          '</label>' +
          '<button class="btn btn--primary" type="submit" id="main-submit">开始</button>' +
        '</div>' +
        '<div id="main-error"></div>' +
      '</form>' +
      '<p class="main-github-note mono" id="github-note" hidden>新建项目会自动创建私有 GitHub 仓库</p>' +
    '</section>' +
    '<div id="github-entry"></div>' +
    '<section class="list-section">' +
      '<div class="list-head mono"><span>项目</span></div>' +
      '<div id="project-list">' + skeleton(3) + '</div>' +
    '</section>' +
  '</div>';

  const form = root.querySelector('#main-form');
  const idea = root.querySelector('#idea');
  const name = root.querySelector('#name');
  const submit = root.querySelector('#main-submit');
  const errorBox = root.querySelector('#main-error');
  const list = root.querySelector('#project-list');
  const githubEntry = root.querySelector('#github-entry');
  const githubNote = root.querySelector('#github-note');

  async function loadGithubEntry() {
    try {
      const res = await api('/api/v2/settings', { signal: ctx.signal });
      if (ctx.signal && ctx.signal.aborted) return;
      if (res && res.github && res.github.connected) {
        githubEntry.innerHTML = '<a class="github-entry" href="#/github">' +
          '<span>从 GitHub 导入仓库</span><span class="github-entry-arrow mono" aria-hidden="true">→</span>' +
        '</a>';
        githubNote.hidden = false;
      } else {
        githubEntry.innerHTML = '';
        githubNote.hidden = true;
      }
    } catch {
      /* 设置不可用时保持不显示入口 */
    }
  }

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (submit.disabled) return;
    const text = idea.value.trim();
    if (text.length < 6) {
      errorBox.innerHTML = errorLine('再多写几个字，把想法说清楚。');
      idea.focus();
      return;
    }
    errorBox.innerHTML = '';
    submit.disabled = true;
    submit.textContent = '创建中…';
    try {
      const res = await api('/api/v2/projects', { method: 'POST', body: { idea: text, name: name.value.trim() || undefined } });
      const project = res && res.project;
      if (!project || !project.id) throw new Error('没有拿到项目 ID');
      if (res.github && res.github.fullName) {
        showToast('已创建 GitHub 仓库 ' + res.github.fullName);
      } else if (res.githubError) {
        showToast('项目已创建，但 GitHub 仓库创建失败：' + shortText(res.githubError), 'bad');
      }
      ctx.navigate('#/p/' + encodeURIComponent(project.id));
    } catch (err) {
      errorBox.innerHTML = errorLine(err.message);
      submit.disabled = false;
      submit.textContent = '开始';
    }
  });

  idea.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  let loadingList = false;
  let timer = null;

  function renderList(projects) {
    list.innerHTML = projects.length ? '<div class="project-list">' + projects.map(projectRow).join('') + '</div>' : emptyLine('还没有项目。写一句开始。');
  }

  async function load(options = {}) {
    const silent = Boolean(options.silent);
    if (loadingList) return;
    loadingList = true;
    try {
      const res = await api('/api/v2/home', { signal: ctx.signal });
      if (ctx.signal && ctx.signal.aborted) return;
      const projects = Array.isArray(res && res.projects) ? res.projects : [];
      renderList(projects);
    } catch (err) {
      if (ctx.signal && ctx.signal.aborted) return;
      if (!silent) {
        list.innerHTML = errorLine(err.message) + '<button class="btn btn--text" type="button" id="retry-main">重新加载</button>';
        const retry = list.querySelector('#retry-main');
        if (retry) retry.addEventListener('click', load);
      }
    } finally {
      loadingList = false;
    }
  }

  function refreshSilently() {
    if (document.visibilityState === 'hidden') return;
    load({ silent: true });
  }

  function startTimer() {
    if (timer) return;
    timer = setInterval(refreshSilently, 60000);
  }

  function onFocus() { refreshSilently(); }
  function onVisibility() {
    if (document.visibilityState === 'visible') refreshSilently();
  }
  window.addEventListener('focus', onFocus);
  document.addEventListener('visibilitychange', onVisibility);
  if (ctx.signal) {
    ctx.signal.addEventListener('abort', () => {
      if (timer) { clearInterval(timer); timer = null; }
      window.removeEventListener('focus', onFocus);
      document.removeEventListener('visibilitychange', onVisibility);
    });
  }

  await Promise.all([load(), loadGithubEntry()]);
  startTimer();
}
