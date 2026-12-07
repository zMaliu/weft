// v5 项目壳：顶部返回 + 项目名 + 四步指示；一屏只渲染当前步骤。
import { api, esc, normalizeStep, stepMeta, unlockedSteps, pollJob, STEPS, showToast } from './lib.js';
import { createClarifyStep } from './clarify.js';
import { createFrameworkStep } from './framework.js';
import { createArchitectureStep } from './architecture.js';
import { createProgressStep } from './progress.js';

function projectHeader(project, step, unlocked, busy, hasGithub) {
  const steps = STEPS.map((meta) => {
    const key = meta.key;
    const open = unlocked.includes(key);
    const current = step === key;
    return '<button type="button" class="step' + (current ? ' is-current' : '') + '"' +
      ' data-step="' + key + '"' + (open ? '' : ' disabled') + (busy ? ' disabled' : '') +
      ' aria-current="' + (current ? 'step' : 'false') + '">' +
      '<span class="step-glyph" aria-hidden="true">' + meta.glyph + '</span>' + esc(meta.label) +
    '</button>';
  }).join('');
  return '<div class="header-inner header-inner--project">' +
    '<a class="back-link" href="#/main">← 返回</a>' +
    '<span class="header-project-wrap">' +
      '<span class="header-project" title="' + esc(project.name || '') + '">' + esc(project.name || '未命名项目') + '</span>' +
      (hasGithub ? '<span class="gh-mark mono" title="已关联 GitHub 仓库">GH</span>' : '') +
    '</span>' +
    '<nav class="step-nav" aria-label="步骤">' + steps + '</nav>' +
  '</div>';
}

export async function mount(root, ctx) {
  const id = ctx.id;
  let S = {
    id,
    data: null,
    settings: null,
    step: null,
    job: null,
    error: null,
  };
  let destroyed = false;
  let stepCleanup = null;
  function runStepCleanup() {
    if (typeof stepCleanup === 'function') {
      try { stepCleanup(); } catch { /* ignore */ }
    }
    stepCleanup = null;
  }
  if (ctx.signal) ctx.signal.addEventListener('abort', () => {
    destroyed = true;
    runStepCleanup();
  });

  const headerEl = document.getElementById('site-header');

  function allowedKeys() {
    return unlockedSteps(S.data && S.data.project ? S.data.project.step : 'clarify').map((s) => s.key);
  }

  function syncUrl() {
    if (!S.step) return;
    const next = '#/p/' + encodeURIComponent(id) + '?step=' + S.step;
    try { history.replaceState(null, '', next); } catch { /* ignore */ }
  }

  function paintHeader() {
    if (!S.data || !S.data.project) return;
    const unlocked = allowedKeys();
    headerEl.innerHTML = projectHeader(S.data.project, S.step, unlocked, Boolean(S.job), Boolean(S.data.github));
    headerEl.querySelectorAll('.step-nav .step').forEach((btn) => {
      btn.addEventListener('click', () => {
        const key = btn.getAttribute('data-step');
        if (!unlocked.includes(key) || S.job) return;
        S.step = key;
        syncUrl();
        paint();
      });
    });
  }

  function stepCtx() {
    return {
      id: S.id,
      data: () => S.data,
      settings: () => S.settings,
      job: () => S.job,
      repaint: () => paint(),
      refresh: async () => {
        await loadData();
        paint();
      },
      goStep: (key) => {
        const unlocked = allowedKeys();
        if (!unlocked.includes(key)) return;
        S.step = key;
        syncUrl();
        paint();
      },
      runJob: async ({ label, start }) => {
        if (S.job) return null;
        S.job = { label, elapsed: 0 };
        S.error = null;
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
          S.job = null;
          return job.result || {};
        } catch (err) {
          S.job = null;
          S.error = err && err.message ? err.message : 'AI 任务失败';
          paint();
          return null;
        }
      },
      showError: (err) => {
        S.error = err && err.message ? err.message : String(err || '操作失败');
        paint();
      },
      clearError: () => { S.error = null; },
      onCleanup: (fn) => { stepCleanup = fn; },
    };
  }

  function createStep() {
    const c = stepCtx();
    if (S.step === 'framework') return createFrameworkStep(c);
    if (S.step === 'architecture') return createArchitectureStep(c);
    if (S.step === 'progress') return createProgressStep(c);
    return createClarifyStep(c);
  }

  function paint() {
    if (destroyed) return;
    runStepCleanup();
    paintHeader();
    const jobHTML = S.job
      ? '<div class="job-line" id="job-line"><span class="job-dot" aria-hidden="true"></span>' +
        '<span id="job-label">' + esc(S.job.label) + '</span>' +
        '<span class="job-elapsed" id="job-elapsed"></span></div>'
      : '';
    const errorHTML = S.error
      ? '<p class="inline-error page-error" role="alert">' + esc(S.error) + '</p>'
      : '';
    const localPath = S.data && S.data.project ? S.data.project.localPath : '';
    const localPathHTML = localPath
      ? '<div class="project-local-path mono"><span>本地目录：</span><code>' + esc(localPath) + '</code>' +
          '<button type="button" class="btn btn--text" data-copy-local-path>复制</button></div>'
      : '';
    root.innerHTML = '<div class="view project-view">' + jobHTML + errorHTML + localPathHTML +
      '<section class="step-root" id="step-root"></section></div>';
    const copyPathBtn = root.querySelector('[data-copy-local-path]');
    if (copyPathBtn) {
      copyPathBtn.addEventListener('click', async () => {
        try {
          await navigator.clipboard.writeText(localPath);
          showToast('路径已复制');
        } catch {
          showToast('复制失败，请手动选择路径', 'bad');
        }
      });
    }
    const stepRoot = root.querySelector('#step-root');
    let step;
    try {
      step = createStep();
    } catch (err) {
      stepRoot.innerHTML = '<div class="pane"><p class="empty-line">页面渲染失败。</p><p class="inline-error">' + esc(err.message) + '</p></div>';
      return;
    }
    stepRoot.innerHTML = step.html();
    step.bind(stepRoot);
  }

  async function loadData() {
    const [data, settingsRes] = await Promise.all([
      api('/api/v2/project?id=' + encodeURIComponent(id), { signal: ctx.signal }),
      api('/api/v2/settings', { signal: ctx.signal }).catch(() => null),
    ]);
    if (!data || !data.project) throw new Error('项目不存在');
    S.data = data;
    S.settings = settingsRes || null;
    const requested = ctx.params && ctx.params.get('step');
    const wanted = requested ? normalizeStep(requested) : normalizeStep(data.project.step);
    const unlocked = allowedKeys();
    S.step = unlocked.includes(wanted) ? wanted : normalizeStep(data.project.step);
    if (!unlocked.includes(S.step)) S.step = 'clarify';
  }

  ctx.setTitle('');
  await loadData();
  if (destroyed) return;
  ctx.setTitle(S.data.project.name || '项目');
  syncUrl();
  try {
    const notice = sessionStorage.getItem('loom:notice');
    if (notice) { sessionStorage.removeItem('loom:notice'); showToast(notice, 'bad'); }
  } catch { /* ignore */ }
  paint();
}
