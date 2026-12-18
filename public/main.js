import { api, esc, fmtWhen, stepMeta, STEPS, verdictLabel, verdictTone, skeleton, showToast } from './lib.js';

const VIEWS = {
  projects: { label: '项目', search: '搜索项目或仓库' },
  ideas: { label: '想法', search: '搜索想法' },
  archived: { label: '归档', search: '搜索归档' },
};

function projectNext(project) {
  const { step, stats } = project;
  if (step === 'progress' && stats && !stats.tasks) {
    if (!stats.modules) return { label: project.github ? '梳理代码结构' : '补充模块', step: 'framework' };
    return { label: '规划首批任务', step };
  }
  if (step === 'progress' && stats?.blocked) return { label: '查看阻塞任务', step, tasks: 'blocked' };
  const labels = { clarify: '继续澄清需求', framework: '完善项目框架', architecture: '查看架构设计', progress: '查看任务进度' };
  return { label: labels[step] || labels.clarify, step };
}

function projectHref(project, next = {}) {
  const params = new URLSearchParams();
  if (next.step) params.set('step', next.step);
  if (next.tasks) params.set('tasks', next.tasks);
  return '#/p/' + encodeURIComponent(project.id) + (params.size ? '?' + params : '');
}

function projectDetail(project) {
  const stats = project.stats;
  if (project.github?.syncError) return { text: 'GitHub 同步失败', tone: 'warn' };
  if (project.step === 'progress' && stats?.blocked) return { text: stats.blocked + ' 项任务阻塞', tone: 'warn' };
  if (project.step === 'progress' && stats?.tasks) return { text: '已完成 ' + stats.done + ' / ' + stats.tasks + ' 项任务' };
  return { text: projectNext(project).label };
}

function ideaDetail(idea) {
  if (idea.projectId) return { text: '已转入项目' };
  if (idea.analysisStale) return { text: '待重新分析', tone: 'validate' };
  return { text: verdictLabel(idea.verdict), tone: verdictTone(idea.verdict) };
}

function entryRow(kind, item, archivedView) {
  const project = kind === 'project';
  const title = item.name || item.idea || (project ? '未命名项目' : '未命名想法');
  const detail = project ? projectDetail(item) : ideaDetail(item);
  const badge = project ? stepMeta(item.step).label : '';
  const href = project ? projectHref(item) : '#/ideas/' + encodeURIComponent(item.id);
  const type = project ? '项目' : '想法';
  return '<li class="work-row">' +
    '<a class="work-row-link" href="' + href + '">' +
      '<span class="work-icon work-icon--' + kind + '" aria-hidden="true"></span>' +
      '<span class="work-row-text">' +
        '<span class="work-row-name" title="' + esc(title) + '">' + esc(title) + '</span>' +
        '<span class="work-row-detail' + (detail.tone ? ' is-' + detail.tone : '') + '">' +
          (archivedView ? type + ' · ' : '') + esc(detail.text) +
        '</span>' +
      '</span>' +
      (badge ? '<span class="work-stage">' + esc(badge) + '</span>' : '') +
      '<time class="work-time" datetime="' + esc(item.updatedAt) + '">' + esc(fmtWhen(item.updatedAt)) + '</time>' +
    '</a>' +
    (kind === 'idea' || item.canArchive !== false ? '<details class="work-menu row-menu">' +
      '<summary aria-label="' + esc(title + '的更多操作') + '">⋯</summary>' +
      '<div class="row-menu-list"><button type="button" data-archive-id="' + esc(item.id) + '" data-kind="' + kind + '">' +
        (item.archived ? '恢复' : '归档') +
      '</button></div>' +
    '</details>' : '') +
  '</li>';
}

function resumePanel(project) {
  if (!project) {
    return '<h2>继续工作</h2><p>创建或导入项目后，可从这里继续推进。</p>';
  }
  const next = projectNext(project);
  const detail = projectDetail(project);
  return '<h2>继续工作</h2>' +
    '<p class="work-resume-name">' + esc(project.name || '未命名项目') + '</p>' +
    (detail.text !== next.label ? '<p>' + esc(detail.text) + '</p>' : '') +
    '<a class="work-resume-link" href="' + projectHref(project) + '">' +
      '继续智能体协作' + '<span aria-hidden="true"> →</span></a>';
}

export async function mountMain(root, ctx) {
  const workspaceAdmin = ctx.auth.workspaceAdmin;
  const views = Object.entries(VIEWS).filter(([key]) => workspaceAdmin || key !== 'ideas');
  root.innerHTML = `
    <div class="view workbench">
      <div class="work-heading">
        <h1>工作台</h1>
        <div class="work-actions">
          <a class="btn" href="#/collaboration">协作总览</a>
          ${workspaceAdmin ? '<a class="btn" href="#/github" data-import-link>从 GitHub 导入</a>' : ''}
          <button class="btn btn--primary" type="button" data-compose><span aria-hidden="true">＋ </span>从想法开始</button>
        </div>
      </div>
      <div class="work-layout">
        <section class="work-resume" aria-label="继续工作" data-resume>${skeleton(2)}</section>
        <section class="work-collection" aria-label="工作清单">
          <nav class="work-views" aria-label="清单范围">${views.map(([key, view]) =>
            '<button type="button" data-view="' + key + '" aria-pressed="false">' + view.label +
              '<span class="work-view-count" data-count="' + key + '"></span></button>'
          ).join('')}</nav>
          <div class="work-tools">
            <label class="work-search">
              <span class="work-search-icon" aria-hidden="true"></span><span class="sr-only" data-search-label></span>
              <input type="search" autocomplete="off" data-search>
            </label>
            <label class="work-filter">
              <span class="sr-only">筛选项目阶段或任务状态</span>
              <select data-stage-filter>
                <option value="">全部阶段</option>
                ${STEPS.map((step) => '<option value="' + step.key + '">' + step.label + '</option>').join('')}
                <option value="blocked">任务阻塞</option>
                <option value="unplanned">待规划任务</option>
                <option value="sync-error">同步失败</option>
              </select>
            </label>
          </div>
          <div class="sr-only" aria-live="polite" data-results></div>
          <div class="work-errors" data-list-errors></div>
          <ul class="work-list" data-list></ul>
        </section>
        <section class="work-attention" aria-label="待关注" data-attention hidden>
          <h2>待关注</h2>
          <button type="button" data-quick-filter="blocked">任务阻塞 <strong></strong></button>
          <button type="button" data-quick-filter="unplanned">待规划任务 <strong></strong></button>
          <button type="button" data-quick-filter="sync-error">同步失败 <strong></strong></button>
        </section>
      </div>
      <dialog class="work-dialog" aria-labelledby="compose-title">
        <form class="work-compose" novalidate>
          <div class="work-compose-head">
            <h2 id="compose-title">从想法开始</h2>
            <button class="work-close" type="button" aria-label="关闭新建">×</button>
          </div>
          <div class="work-compose-modes" role="group" aria-label="新建类型"${workspaceAdmin ? '' : ' hidden'}>
            <button type="button" data-mode="project" aria-pressed="true">开始开发项目</button>
            <button type="button" data-mode="idea" aria-pressed="false">先做想法评估</button>
          </div>
          <label>
            <span data-text-label></span>
            <textarea rows="4" maxlength="600" required name="idea" aria-describedby="compose-hint compose-error"></textarea>
          </label>
          <p class="work-compose-hint" id="compose-hint"></p>
          <label><span>名称 <small>选填</small></span><input name="name" maxlength="40" autocomplete="off"></label>
          <p class="inline-error" role="alert" id="compose-error" hidden></p>
          <div class="work-compose-actions">
            <button class="btn" type="submit" name="intent" value="draft">仅保存想法</button>
            <button class="btn btn--primary" type="submit" name="intent" value="continue">保存并验证</button>
          </div>
        </form>
      </dialog>
    </div>`;

  const query = (selector) => root.querySelector(selector);
  const list = query('[data-list]');
  const search = query('[data-search]');
  const stage = query('[data-stage-filter]');
  const viewButtons = root.querySelectorAll('[data-view]');
  const attention = query('[data-attention]');
  const quickFilters = attention.querySelectorAll('[data-quick-filter]');
  const datasets = { projects: { items: null, error: '' }, ideas: { items: workspaceAdmin ? null : [], error: '' } };
  const paths = workspaceAdmin ? { projects: '/api/v2/home?archived=1', ideas: '/api/v2/ideas?archived=1' } : { projects: '/api/v2/home?archived=1' };
  const pending = new Set();
  let view = 'projects';
  let resumeId = '';
  let loadVersion = 0;
  try {
    const saved = sessionStorage.getItem('weft:collection');
    if (views.some(([key]) => key === saved)) view = saved;
    resumeId = localStorage.getItem('weft:last-project') || '';
  } catch { /* 浏览器可能禁用存储 */ }

  function matchesStage(project, filter) {
    if (filter === 'blocked') return project.stats?.blocked > 0;
    if (filter === 'unplanned') return project.step === 'progress' && project.stats?.tasks === 0;
    if (filter === 'sync-error') return Boolean(project.github?.syncError);
    return !filter || project.step === filter;
  }

  function render() {
    const projects = datasets.projects.items || [];
    const ideas = datasets.ideas.items || [];
    const activeProjects = projects.filter((item) => !item.archived);
    const activeIdeas = ideas.filter((item) => !item.archived);
    const archived = [
      ...projects.filter((item) => item.archived).map((item) => ({ kind: 'project', item })),
      ...ideas.filter((item) => item.archived).map((item) => ({ kind: 'idea', item })),
    ].sort((a, b) => String(b.item.updatedAt).localeCompare(String(a.item.updatedAt)));
    const totals = { projects: activeProjects.length, ideas: activeIdeas.length, archived: archived.length };
    for (const button of viewButtons) {
      const key = button.dataset.view;
      button.setAttribute('aria-pressed', String(key === view));
      const count = button.querySelector('[data-count]');
      const ready = key === 'archived' ? datasets.projects.items && datasets.ideas.items : datasets[key].items;
      count.textContent = ready ? totals[key] : '';
    }
    search.placeholder = VIEWS[view].search;
    const importLink = query('[data-import-link]');
    if (importLink) importLink.hidden = view !== 'projects';
    query('.work-actions').hidden = view === 'archived';
    query('[data-search-label]').textContent = search.placeholder;
    stage.closest('label').hidden = view !== 'projects';

    const keys = view === 'archived' ? ['projects', 'ideas'] : [view];
    query('[data-list-errors]').innerHTML = keys.filter((key) => datasets[key].error).map((key) =>
      '<p class="work-list-error" role="alert">' + VIEWS[key].label + '加载失败。' + esc(datasets[key].error) +
        ' <button type="button" class="btn btn--link" data-retry>重试</button></p>'
    ).join('');
    const keyword = search.value.trim().toLowerCase();
    const entries = view === 'archived' ? archived : view === 'projects'
      ? activeProjects.map((item) => ({ kind: 'project', item }))
      : activeIdeas.map((item) => ({ kind: 'idea', item }));
    const visible = entries.filter(({ item }) =>
      (view !== 'projects' || matchesStage(item, stage.value)) &&
      [item.name, item.idea, item.github?.fullName].some((text) => text && text.toLowerCase().includes(keyword))
    );
    const loading = keys.some((key) => !datasets[key].items && !datasets[key].error);
    const failed = keys.some((key) => !datasets[key].items && datasets[key].error);
    const empty = keyword || (view === 'projects' && stage.value)
      ? '没有匹配的结果。'
      : { projects: '还没有项目。可以直接新建，也可以从 GitHub 导入。', ideas: '还没有想法。点击「新建」记录一个想法。', archived: '还没有归档记录。' }[view];
    list.innerHTML = visible.map(({ kind, item }) => entryRow(kind, item, view === 'archived')).join('') +
      (loading ? '<li class="work-list-placeholder" aria-label="正在加载">' + skeleton(3) + '</li>' :
        !visible.length && !failed ? '<li class="work-list-placeholder">' + empty + '</li>' : '');
    query('[data-results]').textContent = loading || failed ? '' : VIEWS[view].label + '，共 ' + visible.length + ' 条结果';

    const resume = activeProjects.find((item) => item.id === resumeId) ||
      activeProjects.find((item) => item.step !== 'progress' || item.stats?.tasks) || activeProjects[0];
    root.querySelector('.work-layout').classList.toggle('work-layout--list-only', view !== 'projects');
    const resumeSection = query('[data-resume]');
    resumeSection.hidden = view !== 'projects';
    if (datasets.projects.items || datasets.projects.error) resumeSection.innerHTML = resumePanel(resume);
    attention.hidden = view !== 'projects' || !activeProjects.length;
    for (const button of quickFilters) {
      const count = activeProjects.filter((item) => matchesStage(item, button.dataset.quickFilter)).length;
      button.querySelector('strong').textContent = count;
      button.disabled = !count;
    }
  }

  async function load({ background = false } = {}) {
    const version = ++loadVersion;
    const keys = Object.keys(paths);
    const results = await Promise.allSettled(keys.map((key) => api(paths[key], { signal: ctx.signal, timeout:12000,retryRead:true })));
    if (ctx.signal?.aborted || version !== loadVersion) return;
    if (background && (list.contains(document.activeElement) || list.querySelector('details[open]') ||
      query('[data-resume]').contains(document.activeElement))) return;
    results.forEach((result, index) => {
      const key = keys[index];
      if (result.status === 'fulfilled' && Array.isArray(result.value?.[key])) {
        datasets[key] = { items: result.value[key], error: '' };
      } else if (!background || !datasets[key].items) {
        datasets[key].error = result.reason?.message || '服务返回了无效的清单。';
      }
    });
    render();
  }

  function setView(next) {
    view = next;
    try { sessionStorage.setItem('weft:collection', next); } catch { /* 浏览器可能禁用存储 */ }
    render();
  }

  for (const button of viewButtons) button.addEventListener('click', () => setView(button.dataset.view));
  for (const button of quickFilters) button.addEventListener('click', () => {
    search.value = '';
    stage.value = button.dataset.quickFilter;
    setView('projects');
    stage.focus();
  });
  search.addEventListener('input', render);
  stage.addEventListener('change', render);
  query('[data-list-errors]').addEventListener('click', (event) => {
    if (event.target.closest('[data-retry]')) void load();
  });

  async function archive(kind, id, archived) {
    if (pending.has(id)) return;
    pending.add(id);
    try {
      await api('/api/v2/' + kind + '/archive', { method: 'POST', body: { id, archived } });
      void load();
      showToast(archived ? '已归档' : '已恢复', 'ok', '', archived ? {
        label: '撤销', onClick: () => archive(kind, id, false),
      } : null);
    } catch (error) {
      showToast(error.message, 'bad');
    } finally {
      pending.delete(id);
    }
  }

  list.addEventListener('click', (event) => {
    const button = event.target.closest('[data-archive-id]');
    if (!button) return;
    const { kind, archiveId } = button.dataset;
    const details = button.closest('details');
    details.open = false;
    details.querySelector('summary').focus();
    const entry = datasets[kind + 's'].items?.find((item) => item.id === archiveId);
    if (entry) void archive(kind, archiveId, !entry.archived);
  });

  function refresh() {
    if (document.visibilityState === 'visible') void load({ background: true });
  }
  const timer = setInterval(refresh, 60000);
  window.addEventListener('focus', refresh);
  document.addEventListener('visibilitychange', refresh);
  ctx.signal?.addEventListener('abort', () => {
    clearInterval(timer);
    window.removeEventListener('focus', refresh);
    document.removeEventListener('visibilitychange', refresh);
  }, { once: true });

  bindComposer(root, ctx);
  render();
  await load();
}

function bindComposer(root, ctx) {
  const dialog = root.querySelector('dialog');
  const form = dialog.querySelector('form');
  const idea = form.elements.idea;
  const name = form.elements.name;
  const error = form.querySelector('#compose-error');
  const close = form.querySelector('.work-close');
  const modeButtons = form.querySelectorAll('[data-mode]');
  const primary = form.querySelector('[value="continue"]');
  const draft = form.querySelector('[value="draft"]');
  let mode = 'project';
  let busy = false;

  function setError(message) {
    error.hidden = !message;
    error.textContent = message;
  }

  function loadDraft() {
    let saved;
    try { saved = JSON.parse(sessionStorage.getItem('weft:draft:' + mode)); } catch { /* 存储不可用 */ }
    idea.value = saved?.idea || '';
    name.value = saved?.name || '';
  }

  function setMode(next) {
    if (mode !== next) {
      mode = next;
      loadDraft();
    }
    const project = mode === 'project';
    form.querySelector('#compose-title').textContent = project ? '开始一个开发项目' : '评估一个想法';
    for (const button of modeButtons) button.setAttribute('aria-pressed', String(button.dataset.mode === mode));
    form.querySelector('[data-text-label]').textContent = project ? '你想开发什么' : '想法描述';
    form.querySelector('#compose-hint').textContent = project
      ? '先写下初步想法，创建后 AI 会和你讨论需求、功能和使用场景。'
      : '写清目标用户、遇到的问题和预期结果。';
    idea.placeholder = project ? '我想做一个……，帮助……解决……' : '你想帮谁解决什么问题？';
    draft.hidden = project;
    primary.textContent = project ? '开始讨论' : '保存并验证';
    setError('');
  }

  root.querySelector('[data-compose]').addEventListener('click', () => {
    loadDraft();
    setMode(mode);
    dialog.showModal();
    idea.focus();
  });
  close.addEventListener('click', () => dialog.close());
  dialog.addEventListener('cancel', (event) => { if (busy) event.preventDefault(); });
  ctx.signal?.addEventListener('abort', () => dialog.close(), { once: true });
  for (const button of modeButtons) button.addEventListener('click', () => setMode(button.dataset.mode));
  form.addEventListener('input', () => {
    setError('');
    try {
      sessionStorage.setItem('weft:draft:' + mode, JSON.stringify({ idea: idea.value, name: name.value }));
    } catch { /* 存储不可用 */ }
  });

  form.addEventListener('submit', async (event) => {
    event.preventDefault();
    if (busy) return;
    const value = idea.value.trim();
    if (value.length < 6) {
      setError('请至少输入 6 个字，说明要解决的问题。');
      idea.focus();
      return;
    }
    setError('');
    busy = true;
    const saveOnly = event.submitter === draft;
    const controls = [...form.querySelectorAll('button, input, textarea')];
    for (const control of controls) control.disabled = true;
    const submit = saveOnly ? draft : primary;
    const label = submit.textContent;
    submit.textContent = '保存中…';
    try {
      const project = mode === 'project';
      const res = await api('/api/v2/agent/threads', {
        method: 'POST', body: { kind: mode, idea: value, name: name.value.trim() || undefined },
      });
      const id = project ? res?.thread?.projectId : res?.thread?.ideaId;
      if (!id) throw new Error('服务未返回新记录。');
      try {
        sessionStorage.removeItem('weft:draft:' + mode);
        sessionStorage.setItem('weft:collection', project ? 'projects' : 'ideas');
      } catch { /* 存储不可用 */ }
      if (ctx.signal?.aborted) return;
      if (res.github?.fullName) showToast('已创建 GitHub 仓库 ' + res.github.fullName);
      else if (res.githubError) showToast('项目已创建，GitHub 建仓失败', 'bad', res.githubError);
      dialog.close();
      ctx.navigate(project ? '#/p/' + encodeURIComponent(id) : '#/ideas/' + encodeURIComponent(id) + (saveOnly ? '?view=details' : ''));
    } catch (err) {
      setError(err.message);
    } finally {
      for (const control of controls) control.disabled = false;
      submit.textContent = label;
      busy = false;
    }
  });
}
