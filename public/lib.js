// v5 双工作区 + 四步项目：基础工具、API、AI 任务轮询。
import { LIFECYCLE } from './lifecycle.js';

export const STEPS = [
  { key: 'clarify', index: 1, label: LIFECYCLE.clarify.label, glyph: '①' },
  { key: 'framework', index: 2, label: LIFECYCLE.framework.label, glyph: '②' },
  { key: 'architecture', index: 3, label: LIFECYCLE.architecture.label, glyph: '③' },
  { key: 'progress', index: 4, label: LIFECYCLE.progress.label, glyph: '④' },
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

export async function api(url, { method = 'GET', body, timeout = 25000, signal, retryRead = false } = {}) {
  const requestMethod = String(method || 'GET').toUpperCase();
  const headers = body == null ? {} : { 'Content-Type': 'application/json' };
  if (!['GET', 'HEAD', 'OPTIONS'].includes(requestMethod)) headers['X-Weft-CSRF'] = '1';
  const attempts=retryRead&&requestMethod==='GET'?2:1;
  for(let attempt=1;attempt<=attempts;attempt++){
    const deadline=AbortSignal.timeout(timeout);
    const requestSignal=signal?AbortSignal.any([signal,deadline]):deadline;
    let res,text;
    try{
      res=await fetch(url,{method:requestMethod,headers,body:body==null?undefined:JSON.stringify(body),signal:requestSignal});
      text=await res.text();
    }catch(error){
      if(signal?.aborted)throw signal.reason||error;
      if(attempt<attempts)continue;
      throw new Error(deadline.aborted?'请求超时，请重试':'网络连接失败，请检查服务是否在运行');
    }
    if([502,503,504].includes(res.status)&&attempt<attempts)continue;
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
  throw new Error('等待作业超时（'+Math.round(timeout/1000)+' 秒），可在交付作业记录查看后续状态。');
}

export function showToast(message, tone = 'ok', detail = '', action = null) {
  const region = document.getElementById('toast-region');
  if (!region) return;
  const el = document.createElement('div');
  el.className = 'toast toast--' + tone;
  const label = detail ? message + ' · ' + detail : message;
  const text = document.createElement('span');
  text.className = 'toast-text';
  text.textContent = label;
  el.appendChild(text);
  let hold = action ? 6000 : 2600;
  if (action && typeof action.onClick === 'function') {
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'toast-action';
    btn.textContent = action.label || '撤销';
    btn.addEventListener('click', () => {
      btn.disabled = true;
      el.classList.add('is-out');
      action.onClick();
    });
    el.appendChild(btn);
  }
  region.appendChild(el);
  setTimeout(() => { el.classList.add('is-out'); }, hold);
  setTimeout(() => { el.remove(); }, hold + 600);
}

export function downloadText(filename, text, type = 'text/markdown;charset=utf-8') {
  const blob = new Blob([text], { type });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1500);
}

export function fileName(value, fallback = 'weft') {
  const text = String(value || '').replace(/[\\/:*?"<>|\s]+/g, '-').replace(/^-+|-+$/g, '');
  return (text || fallback).slice(0, 60);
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
