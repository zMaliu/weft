// v5 想法验证区：列表 / 创建 / 单条分析。
import { api, esc, fmtWhen, verdictLabel, verdictTone, skeleton, emptyLine, errorLine, pollJob, showToast } from './lib.js';

function ideaRow(idea) {
  const label = verdictLabel(idea.verdict);
  return '<a class="idea-row" href="#/ideas/' + encodeURIComponent(idea.id) + '">' +
    '<span class="idea-name">' + esc(idea.name || idea.idea || '未命名想法') + '</span>' +
    '<span class="idea-verdict is-' + verdictTone(idea.verdict) + '">' + esc(label) + '</span>' +
    '<span class="idea-time mono">' + esc(fmtWhen(idea.updatedAt)) + '</span>' +
  '</a>';
}

export async function mountIdeas(root, ctx) {
  root.innerHTML = '<div class="view workspace">' +
    '<section class="capture">' +
      '<form class="start-form" id="idea-form" novalidate>' +
        '<label class="idea-field"><span class="sr-only">一句想法</span>' +
          '<textarea id="idea" class="idea-input" rows="2" maxlength="600" placeholder="一句想法" required></textarea>' +
        '</label>' +
        '<div class="start-row">' +
          '<label class="name-field"><span class="sr-only">想法名（可选）</span>' +
            '<input id="name" class="name-input" maxlength="40" placeholder="名字（可选）">' +
          '</label>' +
          '<button class="btn btn--primary" type="submit" id="idea-submit">验证想法</button>' +
        '</div>' +
        '<div id="idea-error"></div>' +
      '</form>' +
    '</section>' +
    '<section class="list-section">' +
      '<div class="list-head mono"><span>想法</span></div>' +
      '<div id="idea-list">' + skeleton(3) + '</div>' +
    '</section>' +
  '</div>';

  const form = root.querySelector('#idea-form');
  const idea = root.querySelector('#idea');
  const name = root.querySelector('#name');
  const submit = root.querySelector('#idea-submit');
  const errorBox = root.querySelector('#idea-error');
  const list = root.querySelector('#idea-list');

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
      const res = await api('/api/v2/ideas', { method: 'POST', body: { idea: text, name: name.value.trim() || undefined } });
      const created = res && res.idea;
      if (!created || !created.id) throw new Error('没有拿到想法 ID');
      ctx.navigate('#/ideas/' + encodeURIComponent(created.id));
    } catch (err) {
      errorBox.innerHTML = errorLine(err.message);
      submit.disabled = false;
      submit.textContent = '验证想法';
    }
  });

  idea.addEventListener('keydown', (event) => {
    if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') {
      event.preventDefault();
      form.requestSubmit();
    }
  });

  async function load() {
    try {
      const res = await api('/api/v2/ideas', { signal: ctx.signal });
      if (ctx.signal && ctx.signal.aborted) return;
      const ideas = Array.isArray(res && res.ideas) ? res.ideas : [];
      list.innerHTML = ideas.length ? '<div class="idea-list">' + ideas.map(ideaRow).join('') + '</div>' : emptyLine('还没有想法。写一句开始验证。');
    } catch (err) {
      if (ctx.signal && ctx.signal.aborted) return;
      list.innerHTML = errorLine(err.message) + '<button class="btn btn--text" type="button" id="retry-ideas">重新加载</button>';
      const retry = list.querySelector('#retry-ideas');
      if (retry) retry.addEventListener('click', load);
    }
  }
  await load();
}

function fieldValue(analysis, keys) {
  for (const key of keys) {
    const value = analysis[key];
    if (value != null && value !== '' && !(Array.isArray(value) && !value.length)) return value;
  }
  return '';
}

function renderValue(value, className = 'analysis-text') {
  if (value == null || value === '') return '';
  if (Array.isArray(value)) {
    const items = value.map((v) => String(v == null ? '' : v).trim()).filter(Boolean);
    if (!items.length) return '';
    return '<ul class="' + className + ' analysis-list">' + items.map((item) => '<li>' + esc(item) + '</li>').join('') + '</ul>';
  }
  if (typeof value === 'object') return '';
  return '<p class="' + className + '">' + esc(value) + '</p>';
}

function analysisHTML(analysis) {
  if (!analysis || typeof analysis !== 'object') return '';
  const verdict = verdictLabel(analysis.verdict);
  const tone = verdictTone(analysis.verdict);
  const summary = fieldValue(analysis, ['summary', 'oneLine', 'conclusion']);
  const targetUsers = fieldValue(analysis, ['targetUsers', 'targetUser', 'users']);
  const scope = fieldValue(analysis, ['suggestedScope', 'scope', 'inScope']);
  const notNow = fieldValue(analysis, ['notNow', 'notDoing', 'outOfScope', 'notDo']);
  const risks = fieldValue(analysis, ['risks', 'risk']);
  const reasons = fieldValue(analysis, ['rationale', 'reason', 'reasons', 'why']);
  const nextSteps = fieldValue(analysis, ['nextSteps', 'next', 'nextActions']);
  const signals = fieldValue(analysis, ['successSignals', 'signals', 'success']);

  const sections = [
    { label: '目标用户', value: targetUsers },
    { label: '建议范围', value: scope },
    { label: '先不做', value: notNow },
    { label: '风险', value: risks },
    { label: '理由', value: reasons },
    { label: '下一步', value: nextSteps },
    { label: '成功信号', value: signals },
  ].filter((section) => section.value);

  return '<section class="analysis">' +
    '<p class="field-label mono">结论</p>' +
    '<h1 class="verdict is-' + tone + '">' + esc(verdict) + '</h1>' +
    (summary ? '<p class="analysis-summary">' + esc(summary) + '</p>' : '') +
    '<div class="analysis-sections">' + sections.map((section) =>
      '<div class="analysis-section">' +
        '<p class="field-label mono">' + esc(section.label) + '</p>' +
        renderValue(section.value) +
      '</div>').join('') + '</div>' +
  '</section>';
}

function shortText(value) {
  const text = String(value || '建仓失败').replace(/\s+/g, ' ').trim();
  return text.length > 48 ? text.slice(0, 48) + '…' : text;
}

export async function mountIdea(root, ctx) {
  root.innerHTML = '<div class="view idea-detail" id="idea-detail">' + skeleton(3) + '</div>';
  const container = root.querySelector('#idea-detail');
  let state = { idea: null, analysis: null, job: null, error: null };

  function paint() {
    if (!state.idea) {
      container.innerHTML = '';
      return;
    }
    const analysis = state.analysis;
    const projectId = state.idea.projectId;
    let action = '';
    if (analysis) {
      action = projectId
        ? '<p class="quiet">已在主工作区</p><a class="btn btn--text" href="#/p/' + encodeURIComponent(projectId) + '?step=framework">打开项目</a>'
        : '<button type="button" class="btn btn--primary" data-action="transfer"' + (state.job ? ' disabled' : '') + '>转入主工作区</button>';
    } else {
      action = '<button type="button" class="btn btn--primary" data-action="analyze"' + (state.job ? ' disabled' : '') + '>' +
        (state.job ? '验证中…' : '开始验证') + '</button>';
    }
    const jobHTML = state.job
      ? '<div class="job-line"><span class="job-dot" aria-hidden="true"></span><span id="job-label">' + esc(state.job.label) + '</span><span class="job-elapsed" id="job-elapsed"></span></div>'
      : '';
    container.innerHTML =
      '<p class="idea-original">' + esc(state.idea.idea || '') + '</p>' +
      jobHTML +
      (state.error ? '<p class="inline-error" role="alert">' + esc(state.error) + '</p>' : '') +
      (analysis ? analysisHTML(analysis) : '') +
      '<div class="pane-actions">' + action + '</div>';
    bind();
  }

  function bind() {
    const analyzeBtn = container.querySelector('[data-action="analyze"]');
    if (analyzeBtn) analyzeBtn.addEventListener('click', analyze);
    const transferBtn = container.querySelector('[data-action="transfer"]');
    if (transferBtn) transferBtn.addEventListener('click', transfer);
  }

  async function runJob(label, start) {
    state.job = { label };
    state.error = null;
    paint();
    try {
      const res = await start();
      const jobId = res && res.job && res.job.id;
      if (!jobId) throw new Error('没有拿到 AI 任务');
      const job = await pollJob(jobId, {
        signal: ctx.signal,
        onTick: (elapsed) => {
          const el = document.getElementById('job-elapsed');
          if (el) el.textContent = Math.round(elapsed / 1000) + 's';
        },
      });
      state.job = null;
      return job.result || {};
    } catch (err) {
      state.job = null;
      state.error = err && err.message ? err.message : 'AI 任务失败';
      paint();
      return null;
    }
  }

  async function analyze() {
    if (state.job) return;
    const result = await runJob('AI 正在验证想法', () => api('/api/v2/ideas/analyze', {
      method: 'POST', body: { idea: state.idea.id },
    }));
    if (!result) return;
    state.analysis = result.analysis || null;
    state.idea.status = 'analyzed';
    paint();
  }

  async function transfer() {
    if (state.job) return;
    const btn = container.querySelector('[data-action="transfer"]');
    if (btn) { btn.disabled = true; btn.textContent = '转入中…'; }
    try {
      const res = await api('/api/v2/ideas/transfer', { method: 'POST', body: { idea: state.idea.id } });
      const project = res && res.project;
      if (!project || !project.id) throw new Error('没有拿到项目 ID');
      if (res.github && res.github.fullName) {
        showToast('已创建 GitHub 仓库 ' + res.github.fullName);
      } else if (res.githubError) {
        showToast('项目已创建，但 GitHub 仓库创建失败：' + shortText(res.githubError), 'bad');
      }
      ctx.navigate('#/p/' + encodeURIComponent(project.id) + '?step=' + (project.step || 'framework'));
    } catch (err) {
      state.error = err.message;
      paint();
    }
  }

  try {
    const res = await api('/api/v2/idea?id=' + encodeURIComponent(ctx.id), { signal: ctx.signal });
    if (ctx.signal && ctx.signal.aborted) return;
    state.idea = res && res.idea ? res.idea : null;
    state.analysis = res && res.analysis ? res.analysis : (state.idea && state.idea.analysis) || null;
    if (!state.idea) {
      container.innerHTML = emptyLine('想法不存在。');
      return;
    }
    paint();
  } catch (err) {
    if (ctx.signal && ctx.signal.aborted) return;
    container.innerHTML = emptyLine('想法加载失败。') + errorLine(err.message);
  }
}
