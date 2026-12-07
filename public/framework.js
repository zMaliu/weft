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
  if (group === 'tasks') {
    return '<div class="frame-edit" hidden>' +
      '<label class="edit-field"><span class="field-label mono">标题</span><input class="line-input" data-f="title" value="' + esc(item.title || '') + '"></label>' +
      '<label class="edit-field"><span class="field-label mono">模块</span><select class="line-select" data-f="module">' + moduleOptions(framework, item.module) + '</select></label>' +
      '<div class="edit-inline">' +
        '<label class="edit-field"><span class="field-label mono">点数</span><select class="line-select" data-f="estimate">' +
          [1, 2, 3, 5, 8, 13].map((n) => '<option value="' + n + '"' + (Number(item.estimate) === n ? ' selected' : '') + '>' + n + '</option>').join('') +
        '</select></label>' +
        '<label class="edit-field"><span class="field-label mono">状态</span><select class="line-select" data-f="status">' +
          [['todo', '待办'], ['doing', '进行中'], ['blocked', '阻塞'], ['done', '完成']].map((pair) => '<option value="' + pair[0] + '"' + (item.status === pair[0] ? ' selected' : '') + '>' + pair[1] + '</option>').join('') +
        '</select></label>' +
      '</div>' +
      '<label class="edit-field"><span class="field-label mono">负责人</span><input class="line-input" data-f="assignee" value="' + esc(item.assignee || '') + '"></label>' +
      '<label class="edit-field"><span class="field-label mono">分支</span><input class="line-input" data-f="branch" value="' + esc(item.branch || '') + '" placeholder="feat/order-create"></label>' +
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
  const editable = !readonly;
  return '<div class="frame-row" data-group="' + group + '" data-index="' + index + '">' +
    '<div class="frame-row-view">' +
      '<span class="frame-name">' + esc(rowTitle(framework, group, item)) + '</span>' +
      '<span class="frame-desc">' + esc(rowDesc(framework, group, item)) + '</span>' +
      (group === 'modules' && item.aiRole ? '<span class="mini-tag mono module-meta">' + esc(item.aiRole) + '</span>' : '') +
      (group === 'modules' && (item.reviewChecklist || []).length ? '<span class="mini-tag mono module-meta">清单 ' + item.reviewChecklist.length + '</span>' : '') +
      (editable ? '<button type="button" class="btn btn--text" data-edit>编辑</button>' : '') +
      (editable ? '<button type="button" class="btn btn--text btn--danger" data-delete-row>删除</button>' : '') +
    '</div>' +
    (editable ? editForm(framework, group, item, index) : '') +
  '</div>';
}

function scenarioModuleOptions(framework, selected) {
  return '<option value=""' + (!selected ? ' selected' : '') + '>未指定模块</option>' +
    (framework.modules || []).map((m) => '<option value="' + esc(m.id) + '"' + (m.id === selected ? ' selected' : '') + '>' + esc(m.id + ' ' + m.name) + '</option>').join('');
}

function scenarioRowHTML(data, item, index, readonly) {
  const framework = data.framework || {};
  const moduleName = moduleNameById(framework, item.module) || '未指定模块';
  const form = '<div class="frame-edit" hidden>' +
    '<label class="edit-field"><span class="field-label mono">标题</span><input class="line-input" data-sf="title" value="' + esc(item.title || '') + '"></label>' +
    '<label class="edit-field"><span class="field-label mono">说明</span><textarea class="line-input review-checklist-input" rows="2" data-sf="description">' + esc(item.description || '') + '</textarea></label>' +
    '<div class="edit-inline">' +
      '<label class="edit-field"><span class="field-label mono">模块</span><select class="line-select" data-sf="module">' + scenarioModuleOptions(framework, item.module) + '</select></label>' +
      '<label class="edit-field"><span class="field-label mono">优先级</span><select class="line-select" data-sf="priority">' +
        ['P0', 'P1'].map((p) => '<option' + (item.priority === p ? ' selected' : '') + '>' + p + '</option>').join('') +
      '</select></label>' +
    '</div>' +
    '<div class="edit-actions"><button type="button" class="btn btn--text" data-scenario-save>完成</button></div>' +
  '</div>';
  return '<div class="frame-row scenario-row" data-scenario-index="' + index + '">' +
    '<div class="frame-row-view">' +
      '<span class="frame-name">' + esc(item.title || '未命名场景') + '</span>' +
      '<span class="frame-desc">' + esc(item.description || '') + '</span>' +
      '<span class="mini-tag mono">' + esc(item.priority || 'P1') + '</span>' +
      '<span class="mini-tag mono">' + esc(moduleName) + '</span>' +
      (readonly ? '' : '<button type="button" class="btn btn--text" data-scenario-edit>编辑</button>' +
        '<button type="button" class="btn btn--text btn--danger" data-scenario-delete>删除</button>') +
    '</div>' +
    (readonly ? '' : form) +
  '</div>';
}

function scenarioDraftHTML(data, busy) {
  const draft = data.scenarioDraft;
  if (!draft || !Array.isArray(draft.scenarios) || !draft.scenarios.length) return '';
  const framework = data.framework || {};
  return '<div class="scenario-draft">' +
    '<div class="scenario-draft-head"><span>场景草稿</span><span class="mono">' + draft.scenarios.length + ' 条 · 待确认</span></div>' +
    '<div class="scenario-draft-list">' + draft.scenarios.map((item, index) =>
      '<div class="scenario-draft-row" data-draft-index="' + index + '">' +
        '<input class="line-input draft-title-input" data-draft-field="title" value="' + esc(item.title || '') + '" placeholder="场景标题"' + (busy ? ' disabled' : '') + '>' +
        '<div class="draft-inline">' +
          '<select class="line-select" data-draft-field="module"' + (busy ? ' disabled' : '') + '>' + scenarioModuleOptions(framework, item.module) + '</select>' +
          '<select class="line-select draft-priority" data-draft-field="priority"' + (busy ? ' disabled' : '') + '>' +
            ['P0', 'P1'].map((p) => '<option' + (item.priority === p ? ' selected' : '') + '>' + p + '</option>').join('') +
          '</select>' +
        '</div>' +
        '<textarea class="line-input review-checklist-input draft-desc-input" rows="2" data-draft-field="description" placeholder="场景说明"' + (busy ? ' disabled' : '') + '>' + esc(item.description || '') + '</textarea>' +
      '</div>').join('') + '</div>' +
    '<input class="line-input scenario-instruction" data-scenario-instruction placeholder="让 AI 调整：说明调整方向（可选）"' + (busy ? ' disabled' : '') + '>' +
    '<div class="scenario-draft-actions">' +
      '<button type="button" class="btn btn--text" data-action="apply-scenarios" title="默认追加，不覆盖已有场景"' + (busy ? ' disabled' : '') + '>追加应用</button>' +
      '<button type="button" class="btn btn--text" data-action="discard-scenarios"' + (busy ? ' disabled' : '') + '>丢弃</button>' +
      '<button type="button" class="btn btn--text" data-action="regenerate-scenarios"' + (busy ? ' disabled' : '') + '>让 AI 调整</button>' +
    '</div>' +
  '</div>';
}

function scenariosSectionHTML(data, readonly, open, busy) {
  const scenarios = Array.isArray(data.scenarios) ? data.scenarios : [];
  return '<details class="frame-group" data-group="scenario-group"' + (open ? ' open' : '') + '>' +
    '<summary><span class="frame-group-title">场景说明</span><span class="frame-group-count mono">' + scenarios.length + '</span></summary>' +
    '<div class="frame-list">' +
      (scenarios.length ? scenarios.map((item, i) => scenarioRowHTML(data, item, i, readonly)).join('') : '<p class="empty-line">还没有场景。</p>') +
      (readonly ? '' : '<button type="button" class="btn btn--text add-row" data-add-scenario>＋ 添加场景</button>' +
        '<div class="scenario-actions"><button type="button" class="btn btn--text" data-action="generate-scenarios"' + (busy ? ' disabled' : '') + '>' +
          (busy ? '正在建议场景…' : 'AI 建议场景') + '</button></div>') +
      (readonly ? '' : scenarioDraftHTML(data, busy)) +
    '</div>' +
  '</details>';
}

const ADD_LABELS = { modules: '添加模块', tech: '添加技术', interfaces: '添加接口', tasks: '添加任务' };

function groupHTML(framework, group, title, open, readonly, top) {
  const items = sectionItems(framework, group);
  return '<details class="frame-group"' + (open ? ' open' : '') + ' data-group="' + group + '">' +
    '<summary><span class="frame-group-title">' + title + '</span><span class="frame-group-count mono">' + items.length + '</span></summary>' +
    '<div class="frame-list">' +
      (top || '') +
      (items.length ? items.map((item, i) => rowHTML(framework, group, item, i, readonly)).join('') : '<p class="empty-line">暂无。</p>') +
      (!readonly ? '<button type="button" class="btn btn--text add-row" data-add-row="' + group + '">＋ ' + ADD_LABELS[group] + '</button>' : '') +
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

function techConstraintsHTML(data, readonly) {
  const value = data.techConstraints || '';
  if (readonly) return value ? '<p class="tech-constraints-view mono">技术约束：' + esc(value) + '</p>' : '';
  return '<div class="tech-constraints">' +
    '<label class="edit-field"><span class="field-label mono">技术约束</span>' +
      '<textarea class="line-input review-checklist-input" rows="3" data-tech-constraints placeholder="如：必须 Node.js + PostgreSQL；不要 MongoDB">' + esc(value) + '</textarea>' +
    '</label>' +
    '<div class="tech-constraints-actions"><button type="button" class="btn btn--text" data-action="save-constraints">保存技术约束</button></div>' +
  '</div>';
}

function frameworkBody(data, busy, scenarioBusy, scenarioOpen) {
  const framework = data.framework || {};
  const readonly = framework.status === 'confirmed';
  const scenarios = Array.isArray(data.scenarios) ? data.scenarios : [];
  const emptyContent = !['modules', 'tech', 'interfaces', 'tasks'].some((key) => (framework[key] || []).length) && !scenarios.length && !data.scenarioDraft;
  return '<section class="pane framework-pane">' +
    repoAnalyzeHTML(data, busy) +
    (emptyContent && !readonly
      ? '<div class="frame-empty-hint"><span class="mono">还没有框架。</span>' +
          '<button type="button" class="btn btn--text" data-action="generate">AI 生成框架</button></div>'
      : '') +
    '<div class="frame-sections">' +
      groupHTML(framework, 'modules', '模块', true, readonly) +
      groupHTML(framework, 'tech', '技术', false, readonly, techConstraintsHTML(data, readonly)) +
      groupHTML(framework, 'interfaces', '接口', false, readonly) +
      scenariosSectionHTML(data, readonly, scenarioOpen, scenarioBusy) +
      groupHTML(framework, 'tasks', '任务', false, readonly) +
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
  let scenarioOpen = data._scenarioOpen !== undefined ? Boolean(data._scenarioOpen) : Boolean(data.scenarioDraft);

  function html() {
    const busy = Boolean(ctx.job());
    const scenarioBusy = Boolean(ctx.job() && String(ctx.job().label || '').indexOf('场景') >= 0);
    return frameworkBody(data, busy, scenarioBusy, scenarioOpen);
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
      root.querySelectorAll('button, input, select, textarea').forEach((el) => { el.disabled = true; });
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
            else if (field === 'estimate') item.estimate = Number(input.value) || 0;
            else item[field] = input.value.trim();
          });
          form.setAttribute('hidden', '');
          if (editBtn) editBtn.textContent = '编辑';
          setRowView(row, group, item);
        });
      }
    });

    function nextId(prefix, items) {
      let n = items.length + 1;
      const ids = new Set(items.map((item) => item.id));
      while (ids.has(prefix + n)) n += 1;
      return prefix + n;
    }
    root.querySelectorAll('[data-add-row]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const group = btn.getAttribute('data-add-row');
        const modules = Array.isArray(liveFramework.modules) ? liveFramework.modules : [];
        const firstModule = modules[0] ? modules[0].id : '';
        if (group === 'modules') {
          liveFramework.modules = modules.concat([{ id: nextId('M', modules), name: '新模块', responsibility: '', outOfScope: [], aiRole: '', reviewChecklist: [] }]);
        } else if (group === 'tech') {
          liveFramework.tech = (liveFramework.tech || []).concat([{ name: '新技术', why: '' }]);
        } else if (group === 'interfaces') {
          liveFramework.interfaces = (liveFramework.interfaces || []).concat([{ id: nextId('I', liveFramework.interfaces || []), module: firstModule, name: '新接口', method: 'GET', path: '/api/new', request: '', response: '' }]);
        } else if (group === 'tasks') {
          const tasks = liveFramework.tasks || [];
          liveFramework.tasks = tasks.concat([{ id: nextId('T', tasks), module: firstModule, title: '新任务', estimate: 3, status: 'todo', blocker: '', note: '', issue: 0, assignee: '', branch: '' }]);
        }
        ctx.repaint();
      });
    });
    root.querySelectorAll('[data-delete-row]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const row = btn.closest('.frame-row');
        if (!row) return;
        const group = row.getAttribute('data-group');
        const index = Number(row.getAttribute('data-index'));
        if (group === 'modules') {
          const modules = liveFramework.modules || [];
          const removed = modules[index];
          if (!removed) return;
          liveFramework.modules = modules.filter((_, i) => i !== index);
          const fallback = liveFramework.modules[0] ? liveFramework.modules[0].id : '';
          for (const item of (liveFramework.interfaces || [])) if (item.module === removed.id) item.module = fallback;
          for (const task of (liveFramework.tasks || [])) if (task.module === removed.id) task.module = fallback;
          for (const scenario of (ctx.data().scenarios || [])) if (scenario.module === removed.id) scenario.module = fallback;
        } else if (group === 'tech') {
          liveFramework.tech = (liveFramework.tech || []).filter((_, i) => i !== index);
        } else if (group === 'interfaces') {
          liveFramework.interfaces = (liveFramework.interfaces || []).filter((_, i) => i !== index);
        } else if (group === 'tasks') {
          liveFramework.tasks = (liveFramework.tasks || []).filter((_, i) => i !== index);
        }
        ctx.repaint();
      });
    });

    const techConstraints = root.querySelector('[data-tech-constraints]');
    if (techConstraints) techConstraints.addEventListener('input', () => { ctx.data().techConstraints = techConstraints.value; });
    const scenarioGroup = root.querySelector('[data-group="scenario-group"]');
    if (scenarioGroup) {
      scenarioGroup.addEventListener('toggle', () => { scenarioOpen = scenarioGroup.open; data._scenarioOpen = scenarioOpen; });
    }
    root.querySelectorAll('.scenario-row').forEach((row) => {
      const index = Number(row.getAttribute('data-scenario-index'));
      const item = (data.scenarios || [])[index];
      if (!item) return;
      const editBtn = row.querySelector('[data-scenario-edit]');
      const form = row.querySelector('.frame-edit');
      if (editBtn && form) {
        editBtn.addEventListener('click', () => {
          const hidden = form.hasAttribute('hidden');
          if (hidden) form.removeAttribute('hidden'); else form.setAttribute('hidden', '');
          editBtn.textContent = hidden ? '收起' : '编辑';
        });
      }
      const saveBtn = row.querySelector('[data-scenario-save]');
      if (saveBtn && form) {
        saveBtn.addEventListener('click', () => {
          form.querySelectorAll('[data-sf]').forEach((input) => {
            item[input.getAttribute('data-sf')] = input.value.trim();
          });
          data._scenarioOpen = true;
          ctx.repaint();
        });
      }
      const deleteBtn = row.querySelector('[data-scenario-delete]');
      if (deleteBtn) {
        deleteBtn.addEventListener('click', () => {
          data.scenarios = (data.scenarios || []).filter((_, i) => i !== index);
          data._scenarioOpen = true;
          ctx.repaint();
        });
      }
    });
    const addScenario = root.querySelector('[data-add-scenario]');
    if (addScenario) {
      addScenario.addEventListener('click', () => {
        const scenarios = Array.isArray(data.scenarios) ? data.scenarios : [];
        let n = scenarios.length + 1;
        const ids = new Set(scenarios.map((sc) => sc.id));
        while (ids.has('SC' + n)) n += 1;
        scenarios.push({ id: 'SC' + n, title: '新场景', description: '', module: (data.framework.modules[0] || {}).id || '', priority: 'P1' });
        data.scenarios = scenarios;
        data._scenarioOpen = true;
        ctx.repaint();
      });
    }

    root.querySelectorAll('[data-draft-index]').forEach((row) => {
      const draft = ctx.data().scenarioDraft;
      const item = draft && draft.scenarios[Number(row.getAttribute('data-draft-index'))];
      if (!item) return;
      row.querySelectorAll('[data-draft-field]').forEach((input) => {
        input.addEventListener('input', () => { item[input.getAttribute('data-draft-field')] = input.value; });
      });
    });

    async function requestScenarios(instruction) {
      const result = await ctx.runJob({
        label: instruction ? 'AI 正在调整场景' : 'AI 正在建议场景',
        start: () => api('/api/v2/project/scenarios/generate', { method: 'POST', body: { project: ctx.id, instruction } }),
      });
      if (!result) return;
      data.scenarioDraft = result.draft || result;
      data._scenarioOpen = true;
      ctx.repaint();
    }

    async function persistScenarios() {
      await api('/api/v2/project/scenarios/save', { method: 'POST', body: { project: ctx.id, scenarios: ctx.data().scenarios || [] } });
    }

    const actions = {
      async 'save-constraints'() {
        const area = root.querySelector('[data-tech-constraints]');
        const value = area ? area.value : (ctx.data().techConstraints || '');
        await api('/api/v2/project/constraints', { method: 'POST', body: { project: ctx.id, techConstraints: value } });
        ctx.data().techConstraints = value;
        showToast('技术约束已保存');
        await ctx.refresh();
      },
      async 'generate-scenarios'() { await requestScenarios(''); },
      async 'regenerate-scenarios'() {
        const input = root.querySelector('[data-scenario-instruction]');
        await requestScenarios(input ? input.value.trim() : '');
      },
      async 'apply-scenarios'() {
        const draft = ctx.data().scenarioDraft;
        if (!draft || !Array.isArray(draft.scenarios) || !draft.scenarios.length) return;
        const before = (ctx.data().scenarios || []).length;
        const res = await api('/api/v2/project/scenarios/apply', { method: 'POST', body: { project: ctx.id, scenarios: draft.scenarios } });
        let after = res && Array.isArray(res.scenarios) ? res.scenarios.length : null;
        if (after === null) {
          try {
            const fresh = await api('/api/v2/project?id=' + encodeURIComponent(ctx.id));
            after = Array.isArray(fresh.scenarios) ? fresh.scenarios.length : null;
          } catch { after = null; }
        }
        const added = after === null ? Math.max(0, draft.scenarios.length) : Math.max(0, after - before);
        showToast(added > 0 ? '已追加 ' + added + ' 条场景' : '没有新增场景');
        ctx.data().scenarioDraft = null;
        await ctx.refresh();
      },
      async 'discard-scenarios'() {
        await api('/api/v2/project/scenarios/discard', { method: 'POST', body: { project: ctx.id } });
        ctx.data().scenarioDraft = null;
        showToast('已丢弃场景草稿');
        await ctx.refresh();
      },
      async 'analyze-repo'() {
        const result = await ctx.runJob({
          label: '正在分析代码结构',
          start: () => api('/api/v2/project/analyze-repo', { method: 'POST', body: { project: ctx.id } }),
        });
        if (!result) return;
        showToast('已更新模块/架构');
        await ctx.refresh();
        if (ctx.data().scenarioDraft) {
          ctx.data()._scenarioOpen = true;
          ctx.repaint();
        }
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
          await persistScenarios();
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
          await persistScenarios();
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
