// v5 双工作区 + 四步项目：基础工具、API、AI 任务轮询。
export const STEPS = [
  { key: 'clarify', index: 1, label: '澄清', glyph: '①' },
  { key: 'framework', index: 2, label: '框架', glyph: '②' },
  { key: 'architecture', index: 3, label: '架构', glyph: '③' },
  { key: 'progress', index: 4, label: '进度', glyph: '④' },
];

export function stepMeta(key) {
  return STEPS.find((s) => s.key === key) || STEPS[0];
}

export function stepOrder(key) {
  const meta = STEPS.find((s) => s.key === key);
  return meta ? meta.index : 1;
}

export function normalizeStep(value) {
  return STEPS.some((s) => s.key === value) ? value : 'clarify';
}

export function unlockedSteps(projectStep) {
  const order = stepOrder(projectStep);
  return STEPS.filter((s) => s.index <= order);
}

export function workspaceTabs(active) {
  const tabs = [
    { key: 'ideas', label: '想法验证', href: '#/ideas' },
    { key: 'main', label: '主工作区', href: '#/main' },
  ];
  return '<nav class="workspace-tabs" aria-label="工作区">' + tabs.map((tab) =>
    '<a class="workspace-tab' + (active === tab.key ? ' is-active' : '') + '" href="' + tab.href + '"' +
      (active === tab.key ? ' aria-current="page"' : '') + '>' + esc(tab.label) + '</a>').join('') + '</nav>';
}

const VERDICT_MAP = {
  viable: '可行', feasible: '可行', go: '可行', good: '可行', yes: '可行', recommended: '可行', pass: '可行', '可行': '可行',
  needs_validation: '需要验证', need_validation: '需要验证', validate: '需要验证', validation: '需要验证',
  caution: '需要验证',
  uncertain: '需要验证', maybe: '需要验证', conditional: '需要验证', 'needs-validation': '需要验证', '需验证': '需要验证', '需要验证': '需要验证',
  not_recommended: '不建议', not_recommend: '不建议', reject: '不建议', rejected: '不建议', no_go: '不建议',
  'no-go': '不建议', drop: '不建议', bad: '不建议', avoid: '不建议', '不建议': '不建议',
  pending: '待分析', draft: '待分析', analyzing: '待分析', '待分析': '待分析',
};

export function verdictLabel(value) {
  const key = String(value || '').trim().toLowerCase();
  return VERDICT_MAP[key] || VERDICT_MAP[String(value || '').trim()] || '待分析';
}

export function verdictTone(value) {
  const label = verdictLabel(value);
  if (label === '可行') return 'viable';
  if (label === '不建议') return 'no';
  if (label === '需要验证') return 'validate';
  return 'pending';
}

export const $ = (sel, root = document) => root.querySelector(sel);
export const $$ = (sel, root = document) => Array.from(root.querySelectorAll(sel));

export function esc(value) {
  return String(value == null ? '' : value)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

export function clone(value) {
  return value == null ? value : JSON.parse(JSON.stringify(value));
}

export function asArray(value) {
  if (Array.isArray(value)) return value;
  if (value == null || value === '') return [];
  return [value];
}

export function joinList(value) {
  return asArray(value).map((v) => String(v == null ? '' : v)).filter(Boolean).join('，');
}

export function splitList(value) {
  return String(value || '').split(/[,，、\n]/).map((v) => v.trim()).filter(Boolean);
}

export function listOrText(value, { list = false } = {}) {
  if (Array.isArray(value)) return list ? splitList(value.join('，')) : value.join('，');
  return value == null ? (list ? [] : '') : String(value);
}

export function fmtWhen(iso) {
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
  if (days < 7) return days + ' 天前';
  return new Date(t).toLocaleDateString('zh-CN', { month: 'numeric', day: 'numeric' });
}

export async function api(url, { method = 'GET', body, timeout = 25000, signal } = {}) {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeout);
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener('abort', () => controller.abort(), { once: true });
  }
  let res;
  try {
    res = await fetch(url, {
      method,
      headers: body == null ? undefined : { 'Content-Type': 'application/json' },
      body: body == null ? undefined : JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    if (err && err.name === 'AbortError') throw new Error('请求超时，请重试');
    throw new Error('网络连接失败，请检查服务是否在运行');
  } finally {
    clearTimeout(timer);
  }
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { data = text; }
  if (!res.ok) {
    const detail = data && typeof data === 'object' ? (data.error || data.message) : '';
    const err = new Error(detail || '请求失败（HTTP ' + res.status + '）');
    err.status = res.status;
    err.data = data;
    throw err;
  }
  return data;
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function jobErrorText(job) {
  const error = job && job.error;
  if (!error) return 'AI 任务失败';
  if (typeof error === 'string') return error;
  return error.message || error.detail || 'AI 任务失败';
}

/** 统一轮询 AI 任务：1.3s 一次，最长 360s。onTick(elapsedMs, job)。 */
export async function pollJob(jobId, { interval = 1300, timeout = 360000, onTick, signal } = {}) {
  const started = Date.now();
  while (Date.now() - started < timeout) {
    await sleep(interval);
    if (signal && signal.aborted) throw new Error('已取消');
    const payload = await api('/api/ai/jobs/' + encodeURIComponent(jobId), { timeout: 25000, signal });
    const job = payload && payload.job;
    if (!job) throw new Error('没有拿到 AI 任务状态');
    if (onTick) onTick(Date.now() - started, job);
    if (job.status === 'done') return job;
    if (job.status === 'error') {
      const err = new Error(jobErrorText(job));
      err.job = job;
      throw err;
    }
  }
  throw new Error('AI 任务超时（360 秒）');
}

export function showToast(message, tone = 'ok', detail = '') {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const el = document.createElement('div');
  el.className = 'toast toast--' + tone;
  el.textContent = detail ? message + ' · ' + detail : message;
  region.appendChild(el);
  setTimeout(() => { el.classList.add('is-out'); }, 2600);
  setTimeout(() => { el.remove(); }, 3200);
}

export function errorLine(message) {
  if (!message) return '';
  return '<p class="inline-error" role="alert">' + esc(message) + '</p>';
}

export function jobLine(label) {
  return '<div class="job-line" id="job-line"><span class="job-dot" aria-hidden="true"></span><span id="job-label">' + esc(label) + '</span><span class="job-elapsed" id="job-elapsed"></span></div>';
}

export function skeleton(lines = 3) {
  return '<div class="skeleton" aria-hidden="true">' + Array.from({ length: lines }).map(() => '<span></span>').join('') + '</div>';
}

export function emptyLine(text) {
  return '<p class="empty-line">' + esc(text) + '</p>';
}
