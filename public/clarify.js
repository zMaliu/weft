// v4 澄清步骤：想法 → AI 问题（3–5 条）→ 需求画像。
import { api, esc, errorLine, showToast } from './lib.js';

const SUMMARY_FIELDS = [
  { key: 'users', label: '用户' },
  { key: 'goal', label: '目标' },
  { key: 'inScope', label: '范围内' },
  { key: 'outOfScope', label: '不做什么' },
  { key: 'constraints', label: '约束' },
  { key: 'success', label: '成功标准' },
];

const LIST_FIELDS = new Set(['inScope', 'outOfScope', 'constraints', 'success']);

function ideaFold(idea) {
  const text = String(idea || '').trim();
  if (!text) return '';
  return '<details class="idea-fold">' +
    '<summary><span class="micro">想法</span><span class="idea-peek">' + esc(text) + '</span></summary>' +
    '<p class="idea-text">' + esc(text) + '</p>' +
  '</details>';
}

function questionHTML(q, index, answer) {
  const options = Array.isArray(q.options) ? q.options.filter((o) => String(o || '').trim()) : [];
  const chips = options.map((opt) => {
    const on = answer === String(opt);
    return '<button type="button" class="chip' + (on ? ' is-on' : '') + '" data-option="' + esc(opt) + '"' +
      ' data-qid="' + esc(q.id) + '" aria-pressed="' + (on ? 'true' : 'false') + '">' + esc(opt) + '</button>';
  }).join('');
  return '<article class="question" data-qid="' + esc(q.id) + '">' +
    '<h2 class="q-title">' + esc(q.q || q.question || '问题 ' + (index + 1)) + '</h2>' +
    (q.why ? '<p class="q-why">' + esc(q.why) + '</p>' : '') +
    (chips ? '<div class="chips">' + chips + '</div>' : '') +
    '<label class="answer-line"><span class="sr-only">自定义回答</span>' +
      '<input class="line-input" type="text" data-answer-input placeholder="也可以自己写…" value="' +
        esc(options.includes(answer) ? '' : (answer || '')) + '"></label>' +
  '</article>';
}

function questionsView(c, idea) {
  const questions = Array.isArray(c.questions) ? c.questions : [];
  if (!questions.length) {
    return '<section class="pane">' + ideaFold(idea) +
      '<header class="stage-intro"><h2>把一个想法聊成可执行的需求</h2><p>AI 会先追问关键背景，再整理成你可以修改和确认的需求说明。</p></header>' +
      '<div class="pane-actions"><button type="button" class="btn btn--primary" data-action="ask">开始讨论</button><button type="button" class="btn" data-manual-summary>手动填写需求</button></div>' +
    '</section>';
  }
  const answered = questions.filter((q) => String(q.answer || '').trim()).length;
  return '<section class="pane">' + ideaFold(idea) +
    (c.note ? '<div class="clarify-ai-note"><span class="field-label mono">AI 的理解</span><p>' + esc(c.note) + '</p></div>' : '') +
    '<div class="questions">' + questions.map((q, i) => questionHTML(q, i, String(q.answer || ''))).join('') + '</div>' +
    '<label class="clarify-extra"><span class="field-label mono">补充说明</span><textarea class="line-input" rows="2" data-clarify-message placeholder="也可以补充新想法、纠正理解或提出新问题"></textarea></label>' +
    '<div class="pane-actions">' +
      '<span class="answer-count mono" id="answer-count">' + answered + '/' + questions.length + '</span>' +
      '<button type="button" class="btn btn--primary" data-action="submit">回答并继续讨论</button>' +
    '</div>' +
  '</section>';
}

function summaryFieldValue(summary, field) {
  const value = summary ? summary[field.key] : undefined;
  if (Array.isArray(value)) return value.join('，');
  return value == null ? '' : String(value);
}

function summaryForm(summary, idea) {
  return '<section class="pane">' + ideaFold(idea) +
    '<form class="summary-form" id="summary-form">' +
      '<div class="summary-grid">' + SUMMARY_FIELDS.map((field) => {
        const value = esc(summaryFieldValue(summary, field));
        const control = LIST_FIELDS.has(field.key)
          ? '<textarea class="line-input summary-textarea" rows="2" data-field="' + field.key + '">' + value + '</textarea>'
          : '<input class="line-input" type="text" data-field="' + field.key + '" value="' + value + '">';
        return '<label class="summary-field">' +
          '<span class="field-label mono">' + esc(field.label) + '</span>' + control +
        '</label>';
      }).join('') + '</div>' +
      '<div class="pane-actions">' +
        '<button type="submit" class="btn btn--primary" data-action="confirm">确认需求，设计功能</button>' +
        '<button type="submit" class="btn" data-action="save-draft">保存需求草稿</button>' +
      '</div>' +
      '<details class="clarify-followup"><summary>想继续讨论？</summary><label class="clarify-extra"><span class="field-label mono">补充内容</span><textarea class="line-input" rows="2" data-clarify-message placeholder="告诉 AI 还需要修改或讨论什么"></textarea></label><button type="button" class="btn btn--text" data-action="continue-discussion">继续与 AI 讨论</button></details>' +
      '<div id="summary-error" role="status"></div>' +
    '</form>' +
  '</section>';
}

function summaryRead(summary, idea, confirmed) {
  return '<section class="pane">' + ideaFold(idea) +
    '<dl class="summary-read">' + SUMMARY_FIELDS.map((field) => {
      const value = summaryFieldValue(summary, field);
      return '<div class="summary-read-row"><dt class="mono">' + esc(field.label) + '</dt><dd>' + esc(value || '—') + '</dd></div>';
    }).join('') + '</dl>' +
    (confirmed ? '<p class="quiet">需求画像已确认。</p>' : '') +
  '</section>';
}

function summaryObject(original, values) {
  const out = original && typeof original === 'object' ? JSON.parse(JSON.stringify(original)) : {};
  for (const field of SUMMARY_FIELDS) {
    const raw = values[field.key] || '';
    const originalValue = original ? original[field.key] : undefined;
    const isList = Array.isArray(originalValue) || (originalValue == null && LIST_FIELDS.has(field.key));
    if (isList) {
      out[field.key] = raw.split(/[,，、\n]/).map((v) => v.trim()).filter(Boolean);
    } else {
      out[field.key] = raw.trim();
    }
  }
  return out;
}

export function createClarifyStep(ctx) {
  const data = ctx.data();
  const clarify = (data && data.clarify) || {};
  const idea = (data && data.project && data.project.idea) || '';
  let manual = false;
  const questions = Array.isArray(clarify.questions) ? clarify.questions : [];
  const answers = new Map();
  for (const q of questions) answers.set(q.id, String(q.answer || ''));

  function html() {
    if (manual) return summaryForm(clarify.summary || { goal: idea }, idea);
    if (clarify.status === 'confirmed') return summaryRead(clarify.summary, idea, true);
    if (clarify.summary && clarify.status !== 'asking') return summaryForm(clarify.summary, idea);
    if (clarify.status === 'ready' && !clarify.summary) {
      return '<section class="pane">' + ideaFold(idea) +
        '<p class="empty-line">把回答整理成需求画像。</p>' +
        '<div class="pane-actions"><button type="button" class="btn btn--primary" data-action="summary">生成需求画像</button></div>' +
      '</section>';
    }
    return questionsView(clarify, idea);
  }

  function bind(root) {
    if (ctx.job()) {
      root.querySelectorAll('button, input, textarea').forEach((el) => { el.disabled = true; });
    }
    const submitBtn = root.querySelector('[data-action="submit"]');
    const askBtn = root.querySelector('[data-action="ask"]');
    const summaryBtn = root.querySelector('[data-action="summary"]');
    const form = root.querySelector('#summary-form');
    const continueBtn = root.querySelector('[data-action="continue-discussion"]');

    function refreshSubmitState() {
      if (!submitBtn) return;
      const count = root.querySelector('#answer-count');
      const answered = questions.filter((q) => String(answers.get(q.id) || '').trim()).length;
      if (count) count.textContent = answered + '/' + questions.length;
      submitBtn.disabled = answered === 0 || Boolean(ctx.job());
    }

    if (questions.length && submitBtn) {
      root.querySelectorAll('.question').forEach((card) => {
        const qid = card.getAttribute('data-qid');
        const input = card.querySelector('[data-answer-input]');
        card.querySelectorAll('.chip').forEach((chip) => {
          chip.addEventListener('click', () => {
            const value = chip.getAttribute('data-option');
            answers.set(qid, value);
            card.querySelectorAll('.chip').forEach((c) => {
              const on = c === chip;
              c.classList.toggle('is-on', on);
              c.setAttribute('aria-pressed', on ? 'true' : 'false');
            });
            if (input) input.value = '';
            refreshSubmitState();
          });
        });
        if (input) {
          input.addEventListener('input', () => {
            answers.set(qid, input.value);
            card.querySelectorAll('.chip').forEach((c) => {
              c.classList.remove('is-on');
              c.setAttribute('aria-pressed', 'false');
            });
            refreshSubmitState();
          });
        }
      });
      refreshSubmitState();
    }

    async function ask(answersPayload, message = '') {
      const result = await ctx.runJob({
        label: 'AI 正在想问题',
        start: () => api('/api/v2/clarify/ask', {
          method: 'POST',
          body: { project: ctx.id, ...(answersPayload ? { answers: answersPayload } : {}), ...(message ? { message } : {}) },
        }),
      });
      if (!result) return;
      const live = ctx.data().clarify;
      if (result.done) {
        const sum = await ctx.runJob({
          label: '正在整理需求画像',
          start: () => api('/api/v2/clarify/summary', { method: 'POST', body: { project: ctx.id } }),
        });
        if (!sum) return;
        live.summary = sum.summary || live.summary || null;
        live.status = 'ready';
        if (Array.isArray(result.questions)) live.questions = result.questions;
        ctx.repaint();
      } else {
        live.questions = Array.isArray(result.questions) ? result.questions : live.questions || [];
        live.round = result.round || live.round || 1;
        live.note = result.note || '';
        live.status = 'asking';
        ctx.repaint();
      }
    }

    if (submitBtn) {
      submitBtn.addEventListener('click', () => {
        const payload = questions.map((q) => ({ id: q.id, answer: String(answers.get(q.id) || '').trim() }));
        const message = root.querySelector('[data-clarify-message]')?.value.trim() || '';
        ask(payload, message);
      });
    }
    if (continueBtn) {
      continueBtn.addEventListener('click', () => {
        const message = root.querySelector('[data-clarify-message]')?.value.trim() || '';
        if (!message) { root.querySelector('[data-clarify-message]')?.focus(); return; }
        ask(null, message);
      });
    }
    if (askBtn) askBtn.addEventListener('click', () => ask(null));
    root.querySelector('[data-manual-summary]')?.addEventListener('click', event => {
      manual = true;
      event.currentTarget.closest('.pane').outerHTML = summaryForm(clarify.summary || { goal: idea }, idea);
      bind(root);
      root.querySelector('#summary-form input')?.focus();
    });
    if (summaryBtn) {
      summaryBtn.addEventListener('click', async () => {
        const result = await ctx.runJob({
          label: '正在整理需求画像',
          start: () => api('/api/v2/clarify/summary', { method: 'POST', body: { project: ctx.id } }),
        });
        if (!result) return;
        const live = ctx.data().clarify;
        live.summary = result.summary || live.summary || null;
        live.status = 'ready';
        ctx.repaint();
      });
    }
    if (form) {
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const button = event.submitter || form.querySelector('[data-action="confirm"]');
        if (!button || button.disabled) return;
        const draft = button.dataset.action === 'save-draft';
        const label = button.textContent;
        const buttons = [...form.querySelectorAll('button[type="submit"]')];
        buttons.forEach(control => { control.disabled = true; });
        button.textContent = draft ? '保存中…' : '确认中…';
        const values = {};
        form.querySelectorAll('[data-field]').forEach((input) => { values[input.getAttribute('data-field')] = input.value; });
        const summary = summaryObject(clarify.summary, values);
        const errBox = form.querySelector('#summary-error');
        try {
          const saved = await api('/api/v2/clarify/save-summary', { method: 'POST', body: { project: ctx.id, summary } });
          if (draft) {
            Object.assign(clarify, saved.clarify);
            if (errBox) errBox.textContent = '需求草稿已保存';
            return;
          }
          await api('/api/v2/clarify/confirm', { method: 'POST', body: { project: ctx.id } });
          await ctx.refresh();
          ctx.goStep('framework');
        } catch (err) {
          if (errBox) errBox.innerHTML = errorLine(err.message);
        } finally {
          buttons.forEach(control => { control.disabled = false; });
          button.textContent = label;
        }
      });
    }
  }

  return { html, bind };
}
