// v4 框架步骤：四个折叠区（模块 / 技术 / 接口 / 任务），行内编辑，AI 生成 / 完善。
import { api, esc, clone, emptyLine, splitList, showToast } from './lib.js';

function moduleNameById(framework, id) {
  const found = (framework.modules || []).find((m) => m.id === id);
  return found ? found.name : (id || '');
}

function sectionItems(framework, group) {
  if (group === 'modules') return Array.isArray(framework.modules) ? framework.modules : [];
  if (group === 'tech') return Array.isArray(framework.tech) ? framework.tech : [];
  if (group === 'interfaces') return Array.isArray(framework.interfaces) ? framework.interfaces : [];
  return Array.isArray(framework.tasks) ? framework.tasks : [];
}

function rowTitle(framework, group, item) {
  if (group === 'interfaces') return item.name || '未命名接口';
  return item.name || item.title || '未命名';
}

function rowDesc(framework, group, item) {
  if (group === 'modules') return item.responsibility || '';
  if (group === 'tech') return item.why || '';
  if (group === 'interfaces') {
    const head = (item.method || 'GET') + ' ' + (item.path || '');
    const detail = item.request || item.response || '';
    return head + (detail ? ' · ' + detail : '');
  }
  return moduleNameById(framework, item.module) + ' · ' + (item.estimate || 0) + ' 点';
}

function moduleOptions(framework, selected) {
  return (framework.modules || []).map((m) =>
    '<option value="' + esc(m.id) + '"' + (m.id === selected ? ' selected' : '') + '>' + esc(m.id + ' ' + m.name) + '</option>').join('');
}

function editForm(framework, group, item, index) {
  if (group === 'modules') {
    return '<div class="frame-edit" hidden>' +
      '<label class="edit-field"><span class="field-label mono">名称</span><input class="line-input" data-f="name" value="' + esc(item.name || '') + '"></label>' +
      '<label class="edit-field"><span class="field-label mono">职责</span><input class="line-input" data-f="responsibility" value="' + esc(item.responsibility || '') + '"></label>' +
      '<label class="edit-field"><span class="field-label mono">不做什么</span><input class="line-input" data-f="outOfScope" value="' + esc((item.outOfScope || []).join('，')) + '" placeholder="逗号分隔"></label>' +
      '<label class="edit-field"><span class="field-label mono">AI 职责</span><input class="line-input" data-f="aiRole" value="' + esc(item.aiRole || '') + '" placeholder="如 前端/后端/数据/审核"></label>' +
      '<label class="edit-field"><span class="field-label mono">审核清单</span><textarea class="line-input review-checklist-input" rows="3" data-f="reviewChecklist" placeholder="每行一条">' + esc((item.reviewChecklist || []).join('\n')) + '</textarea></label>' +
      '<div class="edit-actions"><button type="button" class="btn btn--text" data-save-row>完成</button></div>' +
    '</div>';
  }
  if (group === 'tech') {
    return '<div class="frame-edit" hidden>' +
      '<label class="edit-field"><span class="field-label mono">名称</span><input class="line-input" data-f="name" value="' + esc(item.name || '') + '"></label>' +
      '<label class="edit-field"><span class="field-label mono">为什么</span><input class="line-input" data-f="why" value="' + esc(item.why || '') + '"></label>' +
      '<div class="edit-actions"><button type="button" class="btn btn--text" data-save-row>完成</button></div>' +
    '</div>';
  }
  return '<div class="frame-edit" hidden>' +
    '<label class="edit-field"><span class="field-label mono">名称</span><input class="line-input" data-f="name" value="' + esc(item.name || '') + '"></label>' +
    '<div class="edit-inline">' +
      '<label class="edit-field"><span class="field-label mono">方法</span><select class="line-select" data-f="method">' +
        ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((m) => '<option' + (m === item.method ? ' selected' : '') + '>' + m + '</option>').join('') +
      '</select></label>' +
      '<label class="edit-field"><span class="field-label mono">路径</span><input class="line-input" data-f="path" value="' + esc(item.path || '') + '"></label>' +
    '</div>' +
    '<label class="edit-field"><span class="field-label mono">模块</span><select class="line-select" data-f="module">' + moduleOptions(framework, item.module) + '</select></label>' +
    '<label class="edit-field"><span class="field-label mono">请求</span><input class="line-input" data-f="request" value="' + esc(item.request || '') + '"></label>' +
    '<label class="edit-field"><span class="field-label mono">返回</span><input class="line-input" data-f="response" value="' + esc(item.response || '') + '"></label>' +
    '<div class="edit-actions"><button type="button" class="btn btn--text" data-save-row>完成</button></div>' +
  '</div>';
}

function rowHTML(framework, group, item, index, readonly) {
  const editable = !readonly && group !== 'tasks';
  return '<div class="frame-row" data-group="' + group + '" data-index="' + index + '">' +
    '<div class="frame-row-view">' +
      '<span class="frame-name">' + esc(rowTitle(framework, group, item)) + '</span>' +
      '<span class="frame-desc">' + esc(rowDesc(framework, group, item)) + '</span>' +
      (group === 'modules' && item.aiRole ? '<span class="mini-tag mono module-meta">' + esc(item.aiRole) + '</span>' : '') +
      (group === 'modules' && (item.reviewChecklist || []).length ? '<span class="mini-tag mono module-meta">清单 ' + item.reviewChecklist.length + '</span>' : '') +
      (editable ? '<button type="button" class="btn btn--text" data-edit>编辑</button>' : '') +
      (editable && group === 'modules' ? '<button type="button" class="btn btn--text btn--danger" data-delete-module>删除</button>' : '') +
    '</div>' +
    (editable ? editForm(framework, group, item, index) : '') +
  '</div>';
}

function groupHTML(framework, group, title, open, readonly) {
  const items = sectionItems(framework, group);
  return '<details class="frame-group"' + (open ? ' open' : '') + ' data-group="' + group + '">' +
    '<summary><span class="frame-group-title">' + title + '</span><span class="frame-group-count mono">' + items.length + '</span></summary>' +
    '<div class="frame-list">' +
      (items.length ? items.map((item, i) => rowHTML(framework, group, item, i, readonly)).join('') : '<p class="empty-line">暂无。</p>') +
      (!readonly && group === 'modules' ? '<button type="button" class="btn btn--text add-row" data-add-module>＋ 添加模块</button>' : '') +
    '</div>' +
  '</details>';
}

function repoAnalyzeHTML(data, busy) {
  const github = data.github;
  if (!github) return '';
  return '<div class="repo-analyze">' +
    '<span class="repo-source mono">代码来自 <a href="' + esc(github.url || '#') + '" target="_blank" rel="noopener">' +
      esc(github.fullName || '') + ' <span aria-hidden="true">↗</span></a> · 重新分析</span>' +
    '<button type="button" class="btn btn--text" data-action="analyze-repo"' + (busy ? ' disabled' : '') + '>' +
      (busy ? '正在分析代码结构…' : 'AI 分析代码结构') + '</button>' +
  '</div>' +
  '<p class="repo-analyze-note mono">会覆盖当前模块与架构，任务保留。</p>';
}

function frameworkBody(data, busy) {
  const framework = data.framework || {};
  const readonly = framework.status === 'confirmed';
  return '<section class="pane framework-pane">' +
    repoAnalyzeHTML(data, busy) +
    '<div class="frame-sections">' +
      groupHTML(framework, 'modules', '模块', true, readonly) +
      groupHTML(framework, 'tech', '技术', false, readonly) +
      groupHTML(framework, 'interfaces', '接口', false, readonly) +
      groupHTML(framework, 'tasks', '任务', false, true) +
    '</div>' +
    (readonly
      ? '<p class="quiet">框架已确认。</p>'
      : '<div class="pane-actions">' +
          '<button type="button" class="btn btn--primary" data-action="refine">AI 完善</button>' +
          '<button type="button" class="btn" data-action="confirm">确认框架</button>' +
          '<button type="button" class="btn btn--text" data-action="more" aria-expanded="false">更多</button>' +
        '</div>' +
        '<div class="more-menu" hidden>' +
          '<button type="button" class="btn btn--text" data-action="save">保存草稿</button>' +
          '<button type="button" class="btn btn--text" data-action="regenerate">重新生成</button>' +
        '</div>') +
  '</section>';
}

function emptyBody(data, busy) {
  const framework = data.framework || {};
  const any = ['modules', 'tech', 'interfaces', 'tasks'].some((k) => (framework[k] || []).length);
  const readonly = framework.status === 'confirmed';
  return '<section class="pane empty-pane">' +
    repoAnalyzeHTML(data, busy) +
    '<div class="pane-actions">' +
      (readonly ? '' : '<button type="button" class="btn btn--primary" data-action="generate">AI 生成框架</button>') +
    '</div>' +
  '</section>';
}

export function createFrameworkStep(ctx) {
  const data = ctx.data();
  const framework = data.framework || {};
  const readonly = framework.status === 'confirmed';
  const any = ['modules', 'tech', 'interfaces', 'tasks'].some((k) => (framework[k] || []).length);

  function html() {
    const busy = Boolean(ctx.job());
    if (!any) return emptyBody(data, busy);
    return frameworkBody(data, busy);
  }

  function setRowView(row, group, item) {
    const name = row.querySelector('.frame-name');
    const desc = row.querySelector('.frame-desc');
    const frameworkNow = ctx.data().framework;
    if (name) name.textContent = rowTitle(frameworkNow, group, item);
    if (desc) desc.textContent = rowDesc(frameworkNow, group, item);
    if (group !== 'modules') return;
    row.querySelectorAll('.module-meta').forEach((el) => el.remove());
    if (!desc) return;
    const tags = [];
    if (item.aiRole) tags.push(item.aiRole);
    if ((item.reviewChecklist || []).length) tags.push('清单 ' + item.reviewChecklist.length);
    let anchor = desc;
    for (const text of tags) {
      const tag = document.createElement('span');
      tag.className = 'mini-tag mono module-meta';
      tag.textContent = text;
      anchor.parentNode.insertBefore(tag, anchor.nextSibling);
      anchor = tag;
    }
  }

  function bind(root) {
    if (ctx.job()) {
      root.querySelectorAll('button, input, select').forEach((el) => { el.disabled = true; });
    }
    const liveFramework = ctx.data().framework;

    root.querySelectorAll('.frame-row').forEach((row) => {
      const group = row.getAttribute('data-group');
      const index = Number(row.getAttribute('data-index'));
      const editBtn = row.querySelector('[data-edit]');
      const form = row.querySelector('.frame-edit');
      if (editBtn && form) {
        editBtn.addEventListener('click', () => {
          const isHidden = form.hasAttribute('hidden');
          if (isHidden) form.removeAttribute('hidden'); else form.setAttribute('hidden', '');
          editBtn.textContent = isHidden ? '收起' : '编辑';
        });
      }
      const saveBtn = row.querySelector('[data-save-row]');
      if (saveBtn && form) {
        saveBtn.addEventListener('click', () => {
          const item = sectionItems(liveFramework, group)[index];
          if (!item) return;
          form.querySelectorAll('[data-f]').forEach((input) => {
            const field = input.getAttribute('data-f');
            if (field === 'outOfScope') item.outOfScope = splitList(input.value);
            else if (field === 'reviewChecklist') item.reviewChecklist = input.value.split('\n').map((v) => v.trim()).filter(Boolean);
            else item[field] = input.value.trim();
          });
          form.setAttribute('hidden', '');
          if (editBtn) editBtn.textContent = '编辑';
          setRowView(row, group, item);
        });
      }
    });

    const addModule = root.querySelector('[data-add-module]');
    if (addModule) {
      addModule.addEventListener('click', () => {
        const modules = Array.isArray(liveFramework.modules) ? liveFramework.modules : [];
        let n = modules.length + 1;
        const ids = new Set(modules.map((m) => m.id));
        while (ids.has('M' + n)) n += 1;
        modules.push({ id: 'M' + n, name: '新模块', responsibility: '', outOfScope: [], aiRole: '', reviewChecklist: [] });
        liveFramework.modules = modules;
        ctx.repaint();
      });
    }
    root.querySelectorAll('[data-delete-module]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = btn.closest('.frame-row');
        if (!row) return;
        const index = Number(row.getAttribute('data-index'));
        const modules = Array.isArray(liveFramework.modules) ? liveFramework.modules : [];
        const removed = modules[index];
        if (!removed) return;
        liveFramework.modules = modules.filter((_, i) => i !== index);
        const fallback = liveFramework.modules[0] ? liveFramework.modules[0].id : '';
        for (const item of (liveFramework.interfaces || [])) {
          if (item.module === removed.id) item.module = fallback;
        }
        for (const task of (liveFramework.tasks || [])) {
          if (task.module === removed.id) task.module = fallback;
        }
        ctx.repaint();
      });
    });

    const actions = {
      async 'analyze-repo'() {
        const result = await ctx.runJob({
          label: '正在分析代码结构',
          start: () => api('/api/v2/project/analyze-repo', { method: 'POST', body: { project: ctx.id } }),
        });
        if (!result) return;
        showToast('已更新模块/架构');
        await ctx.refresh();
      },
      async generate() {
        const result = await ctx.runJob({
          label: 'AI 正在搭框架',
          start: () => api('/api/v2/framework/generate', { method: 'POST', body: { project: ctx.id } }),
        });
        if (!result) return;
        await ctx.refresh();
      },
      async refine() {
        const result = await ctx.runJob({
          label: 'AI 正在完善框架',
          start: () => api('/api/v2/framework/refine', {
            method: 'POST',
            body: { project: ctx.id, framework: ctx.data().framework },
          }),
        });
        if (!result) return;
        await ctx.refresh();
      },
      async save() {
        const button = root.querySelector('[data-action="save"]');
        if (button) button.disabled = true;
        try {
          await api('/api/v2/framework/save', { method: 'POST', body: { project: ctx.id, framework: ctx.data().framework } });
          await ctx.refresh();
        } catch (err) {
          if (button) button.disabled = false;
          ctx.showError(err);
        }
      },
      async confirm() {
        const button = root.querySelector('[data-action="confirm"]');
        if (button) { button.disabled = true; button.textContent = '确认中…'; }
        try {
          await api('/api/v2/framework/save', { method: 'POST', body: { project: ctx.id, framework: ctx.data().framework } });
          const res = await api('/api/v2/framework/confirm', { method: 'POST', body: { project: ctx.id } });
          if (res && res.githubError) showToast('GitHub：' + res.githubError, 'bad');
          await ctx.refresh();
          ctx.goStep('architecture');
        } catch (err) {
          if (button) { button.disabled = false; button.textContent = '确认框架'; }
          ctx.showError(err);
        }
      },
      async regenerate() {
        const result = await ctx.runJob({
          label: 'AI 正在重新搭框架',
          start: () => api('/api/v2/framework/generate', { method: 'POST', body: { project: ctx.id } }),
        });
        if (!result) return;
        await ctx.refresh();
      },
    };

    root.querySelectorAll('[data-action]').forEach((btn) => {
      const action = btn.getAttribute('data-action');
      if (action === 'more') {
        btn.addEventListener('click', () => {
          const menu = root.querySelector('.more-menu');
          if (!menu) return;
          const hidden = menu.hasAttribute('hidden');
          if (hidden) menu.removeAttribute('hidden'); else menu.setAttribute('hidden', '');
          btn.setAttribute('aria-expanded', hidden ? 'true' : 'false');
        });
        return;
      }
      if (!actions[action]) return;
      btn.addEventListener('click', () => actions[action]());
    });
  }

  return { html, bind };
}
