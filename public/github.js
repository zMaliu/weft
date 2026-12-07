// v6.1 从 GitHub 导入：列表 / 单个导入 / 导入全部 / 60s 自动刷新。
import { api, esc, fmtWhen, pollJob, showToast, skeleton, emptyLine, errorLine } from './lib.js';

export async function mountGithub(root, ctx) {
  const state = {
    loading: true,
    connected: false,
    login: null,
    repos: [],
    filterPrivate: true,
    filterForks: true,
    onlyUnimported: false,
    busy: null,
    error: null,
    lastRefresh: null,
  };
  let refreshing = false;
  let timer = null;

  root.innerHTML = '<div class="view github-view" id="github-view"></div>';
  const container = root.querySelector('#github-view');

  function filteredRepos() {
    return state.repos.filter((repo) => !state.onlyUnimported || !repo.projectId);
  }

  function repoRow(repo) {
    const imported = Boolean(repo.projectId);
    const badges = [
      '<span class="repo-badge' + (repo.private ? ' is-private' : '') + '">' + (repo.private ? 'private' : 'public') + '</span>',
      repo.fork ? '<span class="repo-badge">fork</span>' : '',
    ].join('');
    const meta = badges +
      '<span class="repo-language">' + esc(repo.language || '—') + '</span>' +
      '<span class="repo-time">' + esc(fmtWhen(repo.updatedAt)) + '</span>';
    const busyOne = state.busy && state.busy.kind === 'one' && state.busy.repo === repo.fullName;
    const status = imported
      ? '<a class="btn btn--text" href="#/p/' + encodeURIComponent(repo.projectId) + '?step=progress">打开项目</a>' +
        '<button type="button" class="repo-retry" data-import="' + esc(repo.fullName) + '" title="重新导入" aria-label="重新导入"' +
          (state.busy ? ' disabled' : '') + '>↻</button>'
      : '<button type="button" class="btn btn--text" data-import="' + esc(repo.fullName) + '"' +
          (state.busy ? ' disabled' : '') + '>' + (busyOne ? '导入中…' : '导入') + '</button>';
    return '<div class="repo-row">' +
      '<div class="repo-main">' +
        '<span class="repo-name">' + esc(repo.fullName) + '</span>' +
        '<span class="repo-meta">' + meta + '</span>' +
      '</div>' +
      '<div class="repo-status">' + status + '</div>' +
    '</div>';
  }

  function repoListHTML() {
    const repos = filteredRepos();
    if (!repos.length) return emptyLine(state.onlyUnimported ? '全部仓库都已导入。' : '这个账号还没有仓库。');
    return '<div class="repo-list">' + repos.map(repoRow).join('') + '</div>';
  }

  function refreshedLine() {
    return '最后刷新：' + (state.lastRefresh ? fmtWhen(state.lastRefresh) : '刚刚');
  }

  function updateRepoView() {
    const list = container.querySelector('#repo-list');
    if (list) {
      list.innerHTML = repoListHTML();
      bindRepoActions(list);
    }
    const line = container.querySelector('#gh-refreshed');
    if (line) line.textContent = refreshedLine();
  }

  function bindRepoActions(scope) {
    scope.querySelectorAll('[data-import]').forEach((btn) => {
      btn.addEventListener('click', () => importOne(btn.getAttribute('data-import')));
    });
  }

  function paint() {
    if (state.loading) {
      container.innerHTML = '<div class="github-loading">' + skeleton(4) + '</div>';
      return;
    }
    if (!state.connected) {
      container.innerHTML = '<section class="pane"><div class="github-line">' +
        '<span class="github-meta">先连接 GitHub</span>' +
        '<a class="btn btn--text" href="#/settings">去设置</a>' +
      '</div></section>';
      return;
    }
    const jobHTML = state.busy
      ? '<div class="job-line"><span class="job-dot" aria-hidden="true"></span>' +
        '<span id="job-label">' + esc(state.busy.label) + '</span><span class="job-elapsed" id="job-elapsed"></span></div>'
      : '';
    container.innerHTML =
      '<div class="github-toolbar">' +
        '<span class="github-account">@' + esc(state.login || 'connected') + '</span>' +
        '<div class="github-options">' +
          '<label class="check-line"><input type="checkbox" data-filter="private"' + (state.filterPrivate ? ' checked' : '') + '> 包含私有仓库</label>' +
          '<label class="check-line"><input type="checkbox" data-filter="forks"' + (state.filterForks ? ' checked' : '') + '> 包含 fork</label>' +
          '<label class="check-line"><input type="checkbox" data-filter="only"' + (state.onlyUnimported ? ' checked' : '') + '> 只看未导入</label>' +
        '</div>' +
        '<button type="button" class="btn btn--primary" data-action="import-all"' +
          (state.busy ? ' disabled' : '') + '>' + (state.busy && state.busy.kind === 'all' ? '导入中…' : '导入全部') + '</button>' +
      '</div>' +
      '<p class="github-refreshed mono" id="gh-refreshed">' + refreshedLine() + '</p>' +
      jobHTML +
      (state.error ? errorLine(state.error) : '') +
      '<div id="repo-list">' + repoListHTML() + '</div>';

    container.querySelectorAll('[data-filter]').forEach((input) => {
      input.addEventListener('change', () => {
        const key = input.getAttribute('data-filter');
        if (key === 'private') state.filterPrivate = input.checked;
        else if (key === 'forks') state.filterForks = input.checked;
        else state.onlyUnimported = input.checked;
        updateRepoView();
      });
    });
    const importAllBtn = container.querySelector('[data-action="import-all"]');
    if (importAllBtn) importAllBtn.addEventListener('click', importAll);
    bindRepoActions(container);
  }

  async function load() {
    state.loading = true;
    state.error = null;
    paint();
    try {
      const res = await api('/api/v2/github/repos', { signal: ctx.signal });
      if (ctx.signal && ctx.signal.aborted) return;
      state.connected = Boolean(res && res.connected);
      state.login = res && res.login ? res.login : null;
      state.repos = Array.isArray(res && res.repos) ? res.repos : [];
      state.lastRefresh = new Date().toISOString();
      state.loading = false;
      paint();
      startTimer();
    } catch (err) {
      if (ctx.signal && ctx.signal.aborted) return;
      state.loading = false;
      state.connected = false;
      state.error = err.message;
      paint();
    }
  }

  async function refreshSilent() {
    if (refreshing || state.loading || state.busy || !state.connected) return;
    if (document.visibilityState === 'hidden') return;
    refreshing = true;
    try {
      const res = await api('/api/v2/github/repos', { signal: ctx.signal });
      if (ctx.signal && ctx.signal.aborted) return;
      if (!res || !res.connected) return;
      state.login = res.login || state.login;
      state.repos = Array.isArray(res.repos) ? res.repos : state.repos;
      state.lastRefresh = new Date().toISOString();
      updateRepoView();
    } catch {
      /* 自动刷新失败保留旧列表 */
    } finally {
      refreshing = false;
    }
  }

  function startTimer() {
    if (timer) return;
    timer = setInterval(() => refreshSilent(), 60000);
  }
  function stopTimer() {
    if (timer) { clearInterval(timer); timer = null; }
  }
  function onFocus() {
    refreshSilent();
  }

  window.addEventListener('focus', onFocus);
  if (ctx.signal) {
    ctx.signal.addEventListener('abort', () => {
      stopTimer();
      window.removeEventListener('focus', onFocus);
    });
  }

  async function importOne(fullName) {
    if (state.busy) return;
    state.busy = { kind: 'one', repo: fullName, label: '正在导入 ' + fullName + '…' };
    state.error = null;
    paint();
    try {
      const res = await api('/api/v2/github/import', { method: 'POST', body: { repo: fullName } });
      if (res && res.skipped) showToast('这个仓库已经在主工作区');
      else showToast('已导入 1 个');
      state.busy = null;
      await load();
    } catch (err) {
      state.busy = null;
      state.error = err.message;
      paint();
    }
  }

  async function importAll() {
    if (state.busy) return;
    state.busy = { kind: 'all', label: '正在导入…' };
    state.error = null;
    paint();
    try {
      const res = await api('/api/v2/github/import-all', {
        method: 'POST',
        body: { includePrivate: state.filterPrivate, includeForks: state.filterForks },
      });
      const jobId = res && res.job && res.job.id;
      if (!jobId) throw new Error('没有拿到导入任务');
      const job = await pollJob(jobId, {
        signal: ctx.signal,
        onTick: (elapsed) => {
          const el = document.getElementById('job-elapsed');
          if (el) el.textContent = Math.round(elapsed / 1000) + 's';
        },
      });
      const result = job.result || {};
      state.busy = null;
      await load();
      const imported = Array.isArray(result.imported) ? result.imported.length : 0;
      const skipped = Array.isArray(result.skipped) ? result.skipped.length : 0;
      const failed = Array.isArray(result.failed) ? result.failed.length : 0;
      let detail = '';
      if (skipped) detail = skipped + ' 个已存在';
      if (failed) detail = (detail ? detail + ' · ' : '') + failed + ' 个失败';
      showToast('已导入 ' + imported + ' 个', failed ? 'bad' : 'ok', detail || '');
    } catch (err) {
      state.busy = null;
      state.error = err.message;
      paint();
    }
  }

  await load();
}
