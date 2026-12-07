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

function analysisHTML(analysis, evidenceRounds) {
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
    '<p class="analysis-evidence mono">证据来自 ' + (Number(evidenceRounds) || 0) + ' 轮回答</p>' +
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

function qaRounds(idea) {
  return (Array.isArray(idea && idea.qa) ? idea.qa : [])
    .filter((round) => round && Array.isArray(round.questions) && round.questions.length)
    .slice()
    .sort((a, b) => Number(a.round) - Number(b.round));
}

function answerFor(round, question) {
  const found = (round.answers || []).find((a) => a && a.question === question.question);
  return found ? found.answer || '' : '';
}

function evidenceRoundCount(idea) {
  return (Array.isArray(idea && idea.qa) ? idea.qa : []).filter((round) =>
    round && Array.isArray(round.answers) && round.answers.some((a) => a && a.answer && a.answer.trim())
  ).length;
}

function qaRoundsHTML(idea) {
  const rounds = qaRounds(idea);
  if (!rounds.length) return '<p class="empty-line">还没有追问记录。点击「AI 追问」开始。</p>';
  const latest = rounds[rounds.length - 1].round;
  return rounds.map((round) =>
    '<details class="qa-round" data-round="' + Number(round.round) + '"' + (Number(round.round) === Number(latest) ? ' open' : '') + '>' +
      '<summary><span>第 ' + Number(round.round) + ' 轮</span><span class="mono">' + round.questions.length + ' 个问题</span></summary>' +
      '<div class="qa-cards">' + round.questions.map((q, index) =>
        '<div class="qa-card">' +
          '<p class="qa-question"><span class="qa-index mono">Q' + (index + 1) + '</span>' + esc(q.question || '') + '</p>' +
          (q.why ? '<p class="qa-why">为什么问：' + esc(q.why) + '</p>' : '') +
          '<textarea class="line-input qa-answer" rows="2" data-qa-question="' + esc(q.question || '') + '" placeholder="你的回答">' + esc(answerFor(round, q)) + '</textarea>' +
        '</div>').join('') + '</div>' +
      '<div class="qa-actions"><button type="button" class="btn btn--text" data-action="save-answers" data-round="' + Number(round.round) + '">保存回答</button></div>' +
    '</details>').join('');
}

export async function mountIdea(root, ctx) {
  root.innerHTML = '<div class="view idea-detail" id="idea-detail">' + skeleton(3) + '</div>';
  const container = root.querySelector('#idea-detail');
  let state = { idea: null, analysis: null, job: null, error: null };
  if (ctx.signal) ctx.signal.addEventListener('abort', () => { if (modalEl) closeTransferModal(); });

  function evidenceRounds() {
    return evidenceRoundCount(state.idea);
  }

  function paint() {
    if (!state.idea) {
      container.innerHTML = '';
      return;
    }
    const analysis = state.analysis;
    const projectId = state.idea.projectId;
    const rounds = qaRounds(state.idea);
    const busy = Boolean(state.job);
    const atLimit = rounds.length >= 5;
    const evidence = evidenceRounds();

    let askAction = '';
    if (atLimit) {
      askAction = '<span class="qa-limit">已追问 5 轮，可以开始分析或修改。</span>';
    } else {
      askAction = '<button type="button" class="btn btn--text" data-action="ask"' + (busy ? ' disabled' : '') + '>' +
        (busy ? '追问中…' : (rounds.length ? '继续追问' : 'AI 追问')) + '</button>';
    }

    let action = '';
    if (analysis) {
      action = projectId
        ? '<p class="quiet">已在主工作区</p><a class="btn btn--text" href="#/p/' + encodeURIComponent(projectId) + '?step=framework">打开项目</a>'
        : '<button type="button" class="btn" data-action="analyze"' + (busy ? ' disabled' : '') + '>' + (busy ? '分析中…' : '重新分析') + '</button>' +
          '<button type="button" class="btn btn--primary" data-action="transfer"' + (busy ? ' disabled' : '') + '>转入主工作区</button>';
    } else {
      action = '<button type="button" class="btn btn--primary" data-action="analyze"' + (busy ? ' disabled' : '') + '>' +
        (busy ? '分析中…' : '分析可行性') + '</button>';
    }

    const jobHTML = state.job
      ? '<div class="job-line"><span class="job-dot" aria-hidden="true"></span><span id="job-label">' + esc(state.job.label) + '</span><span class="job-elapsed" id="job-elapsed"></span></div>'
      : '';
    const stale = state.idea.analysisStale && analysis
      ? '<p class="analysis-stale mono">想法或回答已修改，可重新分析。</p>'
      : '';

    container.innerHTML =
      '<section class="idea-editor">' +
        '<label class="edit-field"><span class="field-label mono">想法</span>' +
          '<textarea id="idea-text" class="line-input idea-edit-text" rows="4" maxlength="600">' + esc(state.idea.idea || '') + '</textarea>' +
        '</label>' +
        '<label class="edit-field"><span class="field-label mono">名字</span>' +
          '<input id="idea-name" class="line-input idea-edit-name" maxlength="40" value="' + esc(state.idea.name || '') + '">' +
        '</label>' +
        '<div class="idea-edit-actions"><button type="button" class="btn btn--text" data-action="save-idea"' + (busy ? ' disabled' : '') + '>保存修改</button></div>' +
      '</section>' +
      jobHTML +
      (state.error ? '<p class="inline-error" role="alert">' + esc(state.error) + '</p>' : '') +
      '<section class="qa-section">' +
        '<div class="qa-head"><span class="field-label mono">追问记录</span>' + askAction + '</div>' +
        qaRoundsHTML(state.idea) +
      '</section>' +
      (analysis ? analysisHTML(analysis, evidence) : '') +
      stale +
      '<div class="pane-actions">' + action + '</div>';
    bind();
  }

  function bind() {
    const saveIdeaBtn = container.querySelector('[data-action="save-idea"]');
    if (saveIdeaBtn) saveIdeaBtn.addEventListener('click', saveIdea);
    const askBtn = container.querySelector('[data-action="ask"]');
    if (askBtn) askBtn.addEventListener('click', ask);
    container.querySelectorAll('[data-action="save-answers"]').forEach((btn) => {
      btn.addEventListener('click', () => saveAnswers(Number(btn.getAttribute('data-round')), btn));
    });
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

  async function saveIdea() {
    if (state.job) return;
    const textEl = container.querySelector('#idea-text');
    const nameEl = container.querySelector('#idea-name');
    const text = textEl ? textEl.value.trim() : '';
    const name = nameEl ? nameEl.value.trim() : '';
    if (text.length < 6) {
      state.error = '想法至少 6 个字';
      paint();
      return;
    }
    const btn = container.querySelector('[data-action="save-idea"]');
    if (btn) { btn.disabled = true; btn.textContent = '保存中…'; }
    try {
      const res = await api('/api/v2/ideas', { method: 'PATCH', body: { idea: state.idea.id, ideaText: text, name } });
      const next = res && res.idea ? res.idea : null;
      state.idea = Object.assign({}, state.idea, next || { idea: text, name });
      if (next && next.analysis) state.analysis = next.analysis;
      state.error = null;
      showToast('修改已保存');
      paint();
    } catch (err) {
      state.error = err.message;
      paint();
    }
  }

  async function saveAnswers(roundNumber, btn) {
    if (state.job) return;
    const roundEl = btn.closest('.qa-round');
    if (!roundEl) return;
    const answers = [...roundEl.querySelectorAll('[data-qa-question]')].map((area) => ({
      question: area.getAttribute('data-qa-question'),
      answer: area.value.trim(),
    })).filter((a) => a.answer);
    btn.disabled = true;
    btn.textContent = '保存中…';
    try {
      await api('/api/v2/ideas/answers', { method: 'POST', body: { idea: state.idea.id, round: roundNumber, answers } });
      const round = (state.idea.qa || []).find((r) => Number(r.round) === roundNumber);
      if (round) round.answers = answers;
      state.idea.analysisStale = Boolean(state.analysis);
      showToast('回答已保存');
      const evidence = container.querySelector('.analysis-evidence');
      if (evidence) evidence.textContent = '证据来自 ' + evidenceRoundCount(state.idea) + ' 轮回答';
      const stale = container.querySelector('.analysis-stale');
      if (!stale && state.analysis) {
        const note = document.createElement('p');
        note.className = 'analysis-stale mono';
        note.textContent = '想法或回答已修改，可重新分析。';
        const analysisEl = container.querySelector('.analysis');
        if (analysisEl) analysisEl.insertAdjacentElement('afterend', note);
      }
      btn.disabled = false;
      btn.textContent = '保存回答';
    } catch (err) {
      btn.disabled = false;
      btn.textContent = '保存回答';
      state.error = err.message;
      paint();
    }
  }

  async function ask() {
    if (state.job) return;
    const rounds = qaRounds(state.idea);
    if (rounds.length >= 5) return;
    const nextRound = rounds.reduce((max, round) => Math.max(max, Number(round.round) || 0), 0) + 1;
    const result = await runJob('AI 正在追问', () => api('/api/v2/ideas/ask', {
      method: 'POST', body: { idea: state.idea.id, round: nextRound },
    }));
    if (!result) return;
    const questions = Array.isArray(result.questions)
      ? result.questions
      : (result.analysis && Array.isArray(result.analysis.questions) ? result.analysis.questions : []);
    if (!questions.length) {
      state.error = '这一轮没有返回新的问题。';
      paint();
      return;
    }
    const targetRound = Number(result.round) || nextRound;
    const qa = Array.isArray(state.idea.qa) ? state.idea.qa : [];
    const existing = qa.find((round) => Number(round.round) === targetRound);
    if (existing) {
      existing.questions = questions;
      if (!Array.isArray(existing.answers)) existing.answers = [];
    } else {
      qa.push({ round: targetRound, questions, answers: [] });
    }
    state.idea.qa = qa;
    state.idea.analysisStale = Boolean(state.analysis);
    paint();
  }

  async function analyze() {
    if (state.job) return;
    const result = await runJob('AI 正在分析可行性', () => api('/api/v2/ideas/analyze', {
      method: 'POST', body: { idea: state.idea.id },
    }));
    if (!result) return;
    state.analysis = result.analysis || null;
    state.idea.status = 'analyzed';
    state.idea.analysis = state.analysis;
    state.idea.analysisStale = false;
    paint();
  }

  let modalEl = null;
  let pickerPath = null;
  let pickerParent = null;

  function closeTransferModal() {
    if (!modalEl) return;
    if (modalEl._onKey) document.removeEventListener('keydown', modalEl._onKey);
    modalEl.remove();
    modalEl = null;
    pickerPath = null;
    pickerParent = null;
    document.body.style.overflow = '';
  }

  async function renderPicker(panel, path) {
    const list = panel.querySelector('.fs-list');
    const current = panel.querySelector('.fs-current');
    const parentBtn = panel.querySelector('[data-fs-parent]');
    const chooseBtn = panel.querySelector('[data-fs-choose]');
    const error = panel.querySelector('.fs-error');
    if (list) list.innerHTML = '<p class="empty-line">加载中…</p>';
    if (error) error.textContent = '';
    try {
      const q = path ? '?path=' + encodeURIComponent(path) : '';
      const res = await api('/api/v2/fs/list' + q);
      pickerPath = res.path;
      pickerParent = res.parent;
      if (current) current.textContent = res.path;
      if (parentBtn) parentBtn.disabled = !res.parent;
      if (chooseBtn) chooseBtn.disabled = false;
      const dirs = Array.isArray(res.dirs) ? res.dirs : [];
      if (list) {
        list.innerHTML = dirs.length
          ? dirs.map((dir) => '<button type="button" class="fs-dir" data-fs-path="' + esc(dir.path) + '"><span class="mono">▸</span>' + esc(dir.name) + '</button>').join('')
          : '<p class="empty-line">这个文件夹里没有子目录。</p>';
        list.querySelectorAll('[data-fs-path]').forEach((btn) => {
          btn.addEventListener('click', () => renderPicker(panel, btn.getAttribute('data-fs-path')));
        });
      }
    } catch (err) {
      if (error) error.textContent = err && err.message ? err.message : '目录读取失败';
      if (list) list.innerHTML = '';
    }
  }

  function openTransferModal() {
    if (state.job || modalEl) return;
    modalEl = document.createElement('div');
    modalEl.className = 'modal-backdrop';
    modalEl.innerHTML =
      '<div class="modal transfer-modal" role="dialog" aria-modal="true" aria-labelledby="transfer-title">' +
        '<div class="modal-head"><h2 id="transfer-title">转入主工作区</h2><button type="button" class="btn btn--text" data-close>关闭</button></div>' +
        '<div class="modal-body">' +
          '<p class="modal-hint">选择项目在本地使用的文件夹；目录下的文件会作为初版代码位置。</p>' +
          '<label class="edit-field"><span class="field-label mono">本地目录</span>' +
            '<input id="transfer-path" class="line-input" placeholder="/Users/you/Projects/my-app">' +
          '</label>' +
          '<div class="transfer-browse-row"><button type="button" class="btn btn--text" data-browse>浏览…</button></div>' +
          '<div class="fs-picker" hidden>' +
            '<div class="fs-picker-head"><span class="field-label mono">目录选择</span><span class="mono fs-current"></span></div>' +
            '<div class="fs-actions">' +
              '<button type="button" class="btn btn--text" data-fs-parent>上一级</button>' +
              '<button type="button" class="btn btn--text" data-fs-choose>选择此文件夹</button>' +
            '</div>' +
            '<div class="fs-list"></div>' +
            '<div class="fs-mkdir"><input class="line-input" id="fs-new-name" placeholder="新文件夹名称" maxlength="80"><button type="button" class="btn btn--text" data-fs-mkdir>新建文件夹</button></div>' +
            '<p class="fs-error inline-error"></p>' +
          '</div>' +
          '<p class="modal-error inline-error" id="transfer-error"></p>' +
        '</div>' +
        '<div class="modal-actions">' +
          '<button type="button" class="btn btn--text" data-cancel>取消</button>' +
          '<button type="button" class="btn btn--primary" data-confirm>确认转入</button>' +
        '</div>' +
      '</div>';
    document.body.appendChild(modalEl);
    document.body.style.overflow = 'hidden';
    const pathInput = modalEl.querySelector('#transfer-path');
    const picker = modalEl.querySelector('.fs-picker');
    const errorBox = modalEl.querySelector('#transfer-error');
    pathInput.focus();
    modalEl.querySelectorAll('[data-close], [data-cancel]').forEach((btn) => btn.addEventListener('click', closeTransferModal));
    modalEl.addEventListener('click', (event) => { if (event.target === modalEl) closeTransferModal(); });
    const onKey = (event) => { if (event.key === 'Escape') closeTransferModal(); };
    modalEl._onKey = onKey;
    document.addEventListener('keydown', onKey);
    modalEl.querySelector('[data-browse]').addEventListener('click', () => {
      picker.hidden = false;
      renderPicker(picker, null);
    });
    picker.querySelector('[data-fs-parent]').addEventListener('click', () => {
      if (pickerParent) renderPicker(picker, pickerParent);
    });
    picker.querySelector('[data-fs-choose]').addEventListener('click', () => {
      if (!pickerPath) return;
      pathInput.value = pickerPath;
      picker.hidden = true;
    });
    picker.querySelector('[data-fs-mkdir]').addEventListener('click', async () => {
      const nameEl = picker.querySelector('#fs-new-name');
      const name = nameEl ? nameEl.value.trim() : '';
      if (!name || !pickerPath) return;
      const target = pickerPath.replace(/\/+$/, '') + '/' + name;
      try {
        await api('/api/v2/fs/mkdir', { method: 'POST', body: { path: target } });
        if (nameEl) nameEl.value = '';
        renderPicker(picker, target);
      } catch (err) {
        const fsError = picker.querySelector('.fs-error');
        if (fsError) fsError.textContent = err && err.message ? err.message : '新建文件夹失败';
      }
    });
    const confirmBtn = modalEl.querySelector('[data-confirm]');
    confirmBtn.addEventListener('click', async () => {
      const localPath = pathInput.value.trim();
      if (!localPath || localPath[0] !== '/') {
        errorBox.textContent = '请选择或输入一个绝对路径。';
        return;
      }
      confirmBtn.disabled = true;
      confirmBtn.textContent = '转入中…';
      errorBox.textContent = '';
      try {
        const res = await api('/api/v2/ideas/transfer', { method: 'POST', body: { idea: state.idea.id, localPath } });
        const project = res && res.project;
        if (!project || !project.id) throw new Error('没有拿到项目 ID');
        closeTransferModal();
        if (res.github && res.github.fullName) showToast('已创建 GitHub 仓库 ' + res.github.fullName);
        else if (res.githubError) showToast('项目已创建，但 GitHub 仓库创建失败：' + shortText(res.githubError), 'bad');
        ctx.navigate('#/p/' + encodeURIComponent(project.id) + '?step=' + (project.step || 'framework'));
      } catch (err) {
        errorBox.textContent = err && err.message ? err.message : '转入失败';
        confirmBtn.disabled = false;
        confirmBtn.textContent = '确认转入';
      }
    });
  }

  function transfer() {
    openTransferModal();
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
