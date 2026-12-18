// v5 架构步骤：分层 / 目录 / 决策 三个折叠区，可字段级编辑。
import { api, esc, splitList, showToast } from './lib.js';

function layerRows(arch) {
  return Array.isArray(arch.layers) ? arch.layers : [];
}
function folderRows(arch) {
  return Array.isArray(arch.folders) ? arch.folders : [];
}
function decisionRows(arch) {
  return Array.isArray(arch.decisions) ? arch.decisions : [];
}

function interfaceRows(data) {
  return Array.isArray(data.framework?.interfaces) ? data.framework.interfaces : [];
}

function contractModuleOptions(data, selected) {
  const modules = Array.isArray(data.framework?.modules) ? data.framework.modules : [];
  return '<option value=""' + (!selected ? ' selected' : '') + '>未关联模块</option>' + modules.map((item) =>
    '<option value="' + esc(item.id) + '"' + (item.id === selected ? ' selected' : '') + '>' + esc(item.id + ' · ' + item.name) + '</option>').join('');
}

function interfacesHTML(data, readonly) {
  const rows = interfaceRows(data);
  return '<details class="frame-group" name="architecture-section" open data-group="interfaces">' +
    '<summary><span class="frame-group-title">接口契约</span><span class="frame-group-count mono">' + rows.length + '</span></summary>' +
    '<div class="frame-list">' +
      (rows.length ? rows.map((item, index) => '<article class="frame-row api-contract-row" data-api-index="' + index + '">' +
        '<div class="frame-row-view"><span class="frame-name">' + esc(item.name || '未命名接口') + '</span>' +
          '<span class="frame-desc mono">' + esc((item.method || 'GET') + ' ' + (item.path || '/')) + '</span>' +
          (!readonly ? '<button type="button" class="btn btn--text" data-api-edit>编辑</button><button type="button" class="btn btn--text btn--danger" data-api-delete>删除</button>' : '') +
        '</div>' +
        '<div class="api-contract-details"><p><span class="field-label mono">请求</span><span>' + esc(item.request || '待补充') + '</span></p>' +
          '<p><span class="field-label mono">返回</span><span>' + esc(item.response || '待补充') + '</span></p>' +
          '<p><span class="field-label mono">模块</span><span>' + esc((data.framework.modules || []).find((module) => module.id === item.module)?.name || '未关联模块') + '</span></p>' +
          '<p><span class="field-label mono">版本</span><span>' + esc(item.version || '1.0.0') + '</span></p>' +
          '<p><span class="field-label mono">权限</span><span>' + esc(item.auth || '待定义') + '</span></p>' +
          '<p><span class="field-label mono">错误</span><span>' + esc((item.errors || []).join('；') || '待定义') + '</span></p>' +
          '<p><span class="field-label mono">幂等</span><span>' + (item.idempotent ? '可安全重试' : '不可安全重试') + '</span></p></div>' +
        (!readonly ? '<div class="frame-edit" data-api-form hidden>' +
          '<label class="edit-field"><span class="field-label mono">接口名称</span><input class="line-input" data-api-field="name" value="' + esc(item.name || '') + '"></label>' +
          '<label class="edit-field"><span class="field-label mono">关联模块</span><select class="line-select" data-api-field="module">' + contractModuleOptions(data, item.module) + '</select></label>' +
          '<div class="edit-inline"><label class="edit-field"><span class="field-label mono">方法</span><select class="line-select" data-api-field="method">' + ['GET', 'POST', 'PUT', 'PATCH', 'DELETE'].map((method) => '<option' + (method === item.method ? ' selected' : '') + '>' + method + '</option>').join('') + '</select></label>' +
          '<label class="edit-field"><span class="field-label mono">路径</span><input class="line-input" data-api-field="path" value="' + esc(item.path || '/') + '"></label>' +
          '<label class="edit-field"><span class="field-label mono">契约版本</span><input class="line-input" data-api-field="version" value="' + esc(item.version || '1.0.0') + '"></label></div>' +
          '<label class="edit-field"><span class="field-label mono">请求约定</span><textarea class="line-input" data-api-field="request" rows="3">' + esc(item.request || '') + '</textarea></label>' +
          '<label class="edit-field"><span class="field-label mono">返回约定</span><textarea class="line-input" data-api-field="response" rows="3">' + esc(item.response || '') + '</textarea></label>' +
          '<label class="edit-field"><span class="field-label mono">权限要求</span><input class="line-input" data-api-field="auth" value="' + esc(item.auth || '') + '" placeholder="如：登录用户，需有模块编辑权限"></label>' +
          '<label class="edit-field"><span class="field-label mono">错误码</span><textarea class="line-input" data-api-field="errors" rows="2" placeholder="每行一个错误码及触发条件">' + esc((item.errors || []).join('\n')) + '</textarea></label>' +
          '<label class="edit-field"><span class="field-label mono"><input type="checkbox" data-api-field="idempotent"' + (item.idempotent ? ' checked' : '') + '> 可安全重试（幂等）</span></label>' +
          '<div class="edit-actions"><button type="button" class="btn btn--text" data-api-save>完成</button></div>' +
        '</div>' : '') +
      '</article>').join('') : '<p class="empty-line">功能设计确认后，在这里补齐接口与数据约定。</p>') +
      (!readonly ? '<button type="button" class="btn btn--text add-row" data-api-add>＋ 添加接口</button>' : '') +
    '</div>' +
  '</details>';
}

function layerIntro(item) {
  return item.responsibility || '';
}

function rowHTML(group, item, index, readonly) {
  let name = '';
  let desc = '';
  let tags = '';
  let form = '';
  if (group === 'layers') {
    name = item.name || '未命名分层';
    desc = layerIntro(item);
    tags = (item.folders || []).map((f) => '<span class="mini-tag mono">' + esc(f) + '</span>').join('');
    form = '<div class="frame-edit" hidden>' +
      '<label class="edit-field"><span class="field-label mono">名称</span><input class="line-input" data-f="name" value="' + esc(item.name || '') + '"></label>' +
      '<label class="edit-field"><span class="field-label mono">职责</span><input class="line-input" data-f="responsibility" value="' + esc(item.responsibility || '') + '"></label>' +
      '<label class="edit-field"><span class="field-label mono">目录</span><input class="line-input" data-f="folders" value="' + esc((item.folders || []).join('，')) + '" placeholder="逗号分隔"></label>' +
      '<div class="edit-actions"><button type="button" class="btn btn--text" data-save-row>完成</button></div>' +
    '</div>';
  } else if (group === 'folders') {
    name = item.path || '未命名目录';
    desc = item.purpose || '';
    form = '<div class="frame-edit" hidden>' +
      '<label class="edit-field"><span class="field-label mono">路径</span><input class="line-input" data-f="path" value="' + esc(item.path || '') + '"></label>' +
      '<label class="edit-field"><span class="field-label mono">用途</span><input class="line-input" data-f="purpose" value="' + esc(item.purpose || '') + '"></label>' +
      '<div class="edit-actions"><button type="button" class="btn btn--text" data-save-row>完成</button></div>' +
    '</div>';
  } else {
    name = item.question || '未命名决策';
    desc = [item.choice, item.why].filter(Boolean).join(' · ');
    form = '<div class="frame-edit" hidden>' +
      '<label class="edit-field"><span class="field-label mono">问题</span><input class="line-input" data-f="question" value="' + esc(item.question || '') + '"></label>' +
      '<label class="edit-field"><span class="field-label mono">选择</span><input class="line-input" data-f="choice" value="' + esc(item.choice || '') + '"></label>' +
      '<label class="edit-field"><span class="field-label mono">为什么</span><input class="line-input" data-f="why" value="' + esc(item.why || '') + '"></label>' +
      '<div class="edit-actions"><button type="button" class="btn btn--text" data-save-row>完成</button></div>' +
    '</div>';
  }
  return '<div class="frame-row" data-group="' + group + '" data-index="' + index + '">' +
    '<div class="frame-row-view">' +
      '<span class="frame-name">' + esc(name) + '</span>' +
      '<span class="frame-desc">' + esc(desc) + '</span>' +
      (tags ? '<span class="mini-tags">' + tags + '</span>' : '') +
      (readonly ? '' : '<button type="button" class="btn btn--text" data-edit>编辑</button>' +
        '<button type="button" class="btn btn--text btn--danger" data-delete-row>删除</button>') +
    '</div>' +
    (readonly ? '' : form) +
  '</div>';
}

function groupHTML(arch, group, title, open, readonly) {
  const items = group === 'layers' ? layerRows(arch) : group === 'folders' ? folderRows(arch) : decisionRows(arch);
  return '<details class="frame-group"' + (open ? ' open' : '') + ' data-group="' + group + '">' +
    '<summary><span class="frame-group-title">' + title + '</span><span class="frame-group-count mono">' + items.length + '</span></summary>' +
    '<div class="frame-list">' +
      (items.length ? items.map((item, i) => rowHTML(group, item, i, readonly)).join('') : '<p class="empty-line">暂无。</p>') +
      (readonly ? '' : '<button type="button" class="btn btn--text add-row" data-add-row="' + group + '">＋ 添加一行</button>') +
    '</div>' +
  '</details>';
}

function scaffoldFileCount(scaffold) {
  if (!scaffold) return 0;
  if (Array.isArray(scaffold.files)) return scaffold.files.length;
  const n = Number(scaffold.files);
  return Number.isFinite(n) ? n : 0;
}

function buildScaffoldTree(files) {
  const root = { dirs: new Map(), files: [] };
  for (const file of files) {
    const parts = String(file.path || '').split('/').filter(Boolean);
    let node = root;
    for (let i = 0; i < parts.length - 1; i += 1) {
      const name = parts[i];
      if (!node.dirs.has(name)) node.dirs.set(name, { dirs: new Map(), files: [] });
      node = node.dirs.get(name);
    }
    node.files.push(file);
  }
  return root;
}

function scaffoldTreeHTML(node, depth, selectedPath) {
  const pad = depth * 12;
  let out = '';
  for (const name of [...node.dirs.keys()].sort((a, b) => a.localeCompare(b))) {
    out += '<div class="code-dir mono" style="padding-left:' + pad + 'px">' + esc(name) + '/</div>' + scaffoldTreeHTML(node.dirs.get(name), depth + 1, selectedPath);
  }
  for (const file of [...node.files].sort((a, b) => a.path.localeCompare(b.path))) {
    const active = file.path === selectedPath;
    out += '<button type="button" class="code-file mono' + (active ? ' is-active' : '') + '" data-code-file="' + esc(file.path) + '" style="padding-left:' + (pad + 4) + 'px">' + esc(file.path.split('/').pop()) + '</button>';
  }
  return out;
}

function scaffoldFilesHTML(data, scaffold, github) {
  const files = Array.isArray(data._scaffoldFiles) ? data._scaffoldFiles : [];
  if (!files.length) return '';
  const selectedPath = data._scaffoldFileSelected || files[0].path;
  const selected = files.find((f) => f.path === selectedPath) || files[0];
  const tree = buildScaffoldTree(files);
  const prNumber = Number(scaffold.pr) || 0;
  const prHref = scaffold.prUrl || ((github.url || '') + '/pull/' + prNumber);
  const open = data._scaffoldFilesOpen !== false;
  const treeMarkup = scaffoldTreeHTML(tree, 0, selectedPath);
  return '<details class="scaffold-files"' + (open ? ' open' : '') + '>' +
    '<summary><span>初版代码</span><span class="mono">' + files.length + ' 个文件</span></summary>' +
    '<div class="scaffold-files-meta mono">' + esc(github.fullName || '') +
      (scaffold.branch ? ' · 分支 ' + esc(scaffold.branch) : '') +
      (prNumber ? ' · <a href="' + esc(prHref) + '" target="_blank" rel="noopener">PR #' + prNumber + ' ↗</a>' : '') +
    '</div>' +
    '<div class="scaffold-files-body">' +
      '<div class="code-tree">' + treeMarkup + '</div>' +
      '<div class="code-pane"><div class="code-current mono">' + esc(selected.path) + '</div>' +
        '<pre class="code-view"><code>' + esc(selected.content || '') + '</code></pre>' +
      '</div>' +
    '</div>' +
  '</details>';
}

function scaffoldHTML(data, busy) {

  const github = data.github;
  const scaffold = data.scaffold;
  if (!github) return '';
  const status = scaffold ? scaffold.status : '';
  const originKind = data.project && data.project.origin ? data.project.origin.kind : '';
  const empty = scaffold ? status === 'empty' : originKind !== 'github';
  if (!empty && !['generated', 'pr_open', 'merged'].includes(status)) return '';
  if (empty) {
    return '<div class="scaffold-line">' +
      '<span class="scaffold-info mono">空仓库 · 还没有初版代码框架</span>' +
      '<button type="button" class="btn btn--text" data-action="scaffold"' + (busy ? ' disabled' : '') + '>' +
        (busy ? '正在生成代码框架…' : '生成初版代码框架') +
      '</button>' +
    '</div>';
  }
  const files = scaffoldFileCount(scaffold);
  const commit = String(scaffold.commit || '');
  const short = commit ? commit.slice(0, 7) : '';
  const prNumber = Number(scaffold.pr) || 0;
  const prHref = scaffold.prUrl || ((github.url || '') + '/pull/' + prNumber);
  let detail = '初版框架已生成 · ' + files + ' 个文件';
  if (status === 'merged') detail = '初版框架已合并 · ' + files + ' 个文件';
  if (prNumber) {
    detail += ' · PR <a href="' + esc(prHref) + '" target="_blank" rel="noopener">#' + prNumber + ' ↗</a>';
  }
  if (scaffold.branch) detail += ' · 分支 ' + esc(scaffold.branch);
  if (status === 'merged') detail += ' · 已合并';
  if (!prNumber && commit) {
    const commitHref = scaffold.commitUrl || ((github.url || '') + '/commit/' + commit);
    detail += ' · <a href="' + esc(commitHref) + '" target="_blank" rel="noopener">' + esc(short) + ' ↗</a>';
  }
  return '<div class="scaffold-line">' +
    '<span class="scaffold-info mono">' + detail + ' · ' + esc(scaffold.testCommand || '暂无测试命令') + '</span>' +
    '<div class="scaffold-actions">' +
      ((status === 'pr_open' || status === 'merged') ? '<button type="button" class="btn btn--text" data-action="scaffold-files">查看初版代码</button>' : '') +
      '<button type="button" class="btn btn--text" data-action="scaffold" data-force="1"' + (busy ? ' disabled' : '') + '>' +
        (busy ? '正在生成代码框架…' : '重新生成') +
      '</button>' +
    '</div>' +
  '</div>' + scaffoldFilesHTML(data, scaffold, github);
}

export function createArchitectureStep(ctx) {
  const data = ctx.data();
  const arch = data.architecture || {};
  const readonly = arch.status === 'confirmed';
  const hasContent = ['layers', 'folders', 'decisions'].some((key) => (arch[key] || []).length) || interfaceRows(data).length > 0;

  function html() {
    const busy = Boolean(ctx.job() && String(ctx.job().label || '').indexOf('代码框架') >= 0);
    if (!hasContent) {
      return '<section class="pane empty-pane">' +
        '<header class="stage-intro"><h2>先把模块间的接口约定清楚</h2><p>负责人确认接口、数据和权限后，开发任务再进入执行。</p></header>' +
        '<div class="frame-sections">' + interfacesHTML(data, readonly) + '</div>' +
        scaffoldHTML(data, busy) +
        '<div class="pane-actions">' +
          (readonly ? '' : '<button type="button" class="btn btn--primary" data-action="generate">AI 生成架构</button>') +
          (readonly ? '' : '<button type="button" class="btn btn--text" data-action="save">保存接口草稿</button>') +
        '</div>' +
      '</section>';
    }
  return '<section class="pane architecture-pane">' +
    '<header class="stage-intro"><h2>先把模块间的接口约定清楚</h2><p>负责人确认接口、数据和权限后，开发任务再进入执行。</p></header>' +
      scaffoldHTML(data, busy) +
      '<div class="frame-sections">' +
        interfacesHTML(data, readonly) +
        groupHTML(arch, 'layers', '系统分层', false, readonly) +
        groupHTML(arch, 'folders', '目录', false, readonly) +
        groupHTML(arch, 'decisions', '技术决策', false, readonly) +
      '</div>' +
      (readonly
        ? '<p class="quiet">架构已确认。</p>'
        : '<div class="pane-actions">' +
            '<button type="button" class="btn btn--text" data-action="save">保存草稿</button>' +
            '<button type="button" class="btn btn--primary" data-action="refine">AI 完善</button>' +
            '<button type="button" class="btn" data-action="confirm">确认接口设计</button>' +
          '</div>') +
    '</section>';
  }

  function rowViewText(group, item) {
    if (group === 'layers') return { name: item.name || '', desc: item.responsibility || '' };
    if (group === 'folders') return { name: item.path || '', desc: item.purpose || '' };
    return { name: item.question || '', desc: [item.choice, item.why].filter(Boolean).join(' · ') };
  }

  function bind(root) {
    if (ctx.job()) {
      root.querySelectorAll('button, input').forEach((el) => { el.disabled = true; });
    }
    const live = ctx.data().architecture;

    root.querySelectorAll('[data-api-edit]').forEach((button) => {
      button.addEventListener('click', () => {
        const form = button.closest('.api-contract-row')?.querySelector('[data-api-form]');
        if (!form) return;
        form.hidden = !form.hidden;
        button.textContent = form.hidden ? '编辑' : '收起';
      });
    });
    root.querySelectorAll('[data-api-save]').forEach((button) => {
      button.addEventListener('click', () => {
        const row = button.closest('.api-contract-row');
        const item = interfaceRows(data)[Number(row?.dataset.apiIndex)];
        if (!item) return;
        row.querySelectorAll('[data-api-field]').forEach((field) => {
          const key = field.dataset.apiField;
          item[key] = field.type === 'checkbox' ? field.checked : (key === 'errors' ? field.value.split('\n').map((line) => line.trim()).filter(Boolean) : field.value.trim());
        });
        ctx.repaint();
      });
    });
    root.querySelectorAll('[data-api-delete]').forEach((button) => {
      button.addEventListener('click', () => {
        const row = button.closest('.api-contract-row');
        const index = Number(row?.dataset.apiIndex);
        data.framework.interfaces = interfaceRows(data).filter((_, i) => i !== index);
        ctx.repaint();
      });
    });
    root.querySelector('[data-api-add]')?.addEventListener('click', () => {
      const rows = interfaceRows(data);
      const used = new Set(rows.map((item) => item.id));
      let next = rows.length + 1;
      while (used.has('I' + next)) next += 1;
      data.framework.interfaces = rows.concat([{ id: 'I' + next, module: data.framework.modules?.[0]?.id || '', name: '新接口', method: 'GET', path: '/api/new', request: '', response: '', version: '1.0.0', auth: '', errors: [], idempotent: false }]);
      ctx.repaint();
    });

    const filesDetails = root.querySelector('.scaffold-files');
    if (filesDetails) filesDetails.addEventListener('toggle', () => { data._scaffoldFilesOpen = filesDetails.open; });
    root.querySelectorAll('[data-code-file]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const path = btn.getAttribute('data-code-file');
        const files = Array.isArray(ctx.data()._scaffoldFiles) ? ctx.data()._scaffoldFiles : [];
        const file = files.find((f) => f.path === path);
        if (!file) return;
        ctx.data()._scaffoldFileSelected = path;
        root.querySelectorAll('[data-code-file]').forEach((b) => b.classList.toggle('is-active', b === btn));
        const current = root.querySelector('.code-current');
        if (current) current.textContent = file.path;
        const code = root.querySelector('.code-view code');
        if (code) code.textContent = file.content || '';
      });
    });
    const viewFiles = root.querySelector('[data-action="scaffold-files"]');
    if (viewFiles) {
      viewFiles.addEventListener('click', async () => {
        if (viewFiles.disabled) return;
        viewFiles.disabled = true;
        viewFiles.textContent = '加载中…';
        try {
          const res = await api('/api/v2/project/scaffold/files?id=' + encodeURIComponent(ctx.id));
          const files = res && Array.isArray(res.files) ? res.files : [];
          if (!files.length) {
            showToast('没有可查看的文件', 'bad');
            viewFiles.disabled = false;
            viewFiles.textContent = '查看初版代码';
            return;
          }
          ctx.data()._scaffoldFiles = files;
          ctx.data()._scaffoldFileSelected = files[0].path;
          ctx.data()._scaffoldFilesOpen = true;
          ctx.repaint();
        } catch (err) {
          viewFiles.disabled = false;
          viewFiles.textContent = '查看初版代码';
          ctx.showError(err);
        }
      });
    }

    root.querySelectorAll('.frame-row').forEach((row) => {
      const group = row.getAttribute('data-group');
      const index = Number(row.getAttribute('data-index'));
      const editBtn = row.querySelector('[data-edit]');
      const form = row.querySelector('.frame-edit');
      if (editBtn && form) {
        editBtn.addEventListener('click', () => {
          const hidden = form.hasAttribute('hidden');
          if (hidden) form.removeAttribute('hidden'); else form.setAttribute('hidden', '');
          editBtn.textContent = hidden ? '收起' : '编辑';
        });
      }
      const saveBtn = row.querySelector('[data-save-row]');
      if (saveBtn && form) {
        saveBtn.addEventListener('click', () => {
          const list = group === 'layers' ? layerRows(live) : group === 'folders' ? folderRows(live) : decisionRows(live);
          const item = list[index];
          if (!item) return;
          form.querySelectorAll('[data-f]').forEach((input) => {
            const field = input.getAttribute('data-f');
            if (field === 'folders') item.folders = splitList(input.value);
            else item[field] = input.value.trim();
          });
          form.setAttribute('hidden', '');
          if (editBtn) editBtn.textContent = '编辑';
          const view = row.querySelector('.frame-row-view');
          const name = view.querySelector('.frame-name');
          const desc = view.querySelector('.frame-desc');
          const text = rowViewText(group, item);
          if (name) name.textContent = text.name;
          if (desc) desc.textContent = text.desc;
        });
      }
    });

    root.querySelectorAll('[data-add-row]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const group = btn.getAttribute('data-add-row');
        if (group === 'layers') {
          live.layers = layerRows(live);
          live.layers.push({ name: '新分层', responsibility: '', folders: [] });
        } else if (group === 'folders') {
          live.folders = folderRows(live);
          live.folders.push({ path: 'src/new', purpose: '' });
        } else {
          live.decisions = decisionRows(live);
          live.decisions.push({ question: '', choice: '', why: '' });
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
        if (group === 'layers') live.layers = layerRows(live).filter((_, i) => i !== index);
        else if (group === 'folders') live.folders = folderRows(live).filter((_, i) => i !== index);
        else live.decisions = decisionRows(live).filter((_, i) => i !== index);
        ctx.repaint();
      });
    });

    async function generate() {
      const result = await ctx.runJob({
        label: 'AI 正在搭架构',
        start: () => api('/api/v2/architecture/generate', { method: 'POST', body: { project: ctx.id } }),
      });
      if (result) await ctx.refresh();
    }
    async function refine() {
      const result = await ctx.runJob({
        label: 'AI 正在完善架构',
        start: () => api('/api/v2/architecture/refine', { method: 'POST', body: { project: ctx.id, architecture: ctx.data().architecture } }),
      });
      if (result) await ctx.refresh();
    }
    async function confirm() {
      const btn = root.querySelector('[data-action="confirm"]');
      if (btn) { btn.disabled = true; btn.textContent = '确认中…'; }
      try {
        await api('/api/v2/architecture/save', { method: 'POST', body: { project: ctx.id, architecture: ctx.data().architecture } });
        const res = await api('/api/v2/architecture/confirm', { method: 'POST', body: { project: ctx.id } });
        const warning = res && (res.githubWarning || res.githubError);
        if (warning) showToast('GitHub：' + warning, 'bad');
        await ctx.refresh();
        ctx.goStep('progress');
      } catch (err) {
        if (btn) { btn.disabled = false; btn.textContent = '确认接口设计'; }
        ctx.showError(err);
      }
    }

    async function save() {
      try {
        await api('/api/v2/framework/save', { method: 'POST', body: { project: ctx.id, framework: ctx.data().framework } });
        await api('/api/v2/architecture/save', { method: 'POST', body: { project: ctx.id, architecture: ctx.data().architecture } });
        await ctx.refresh();
        showToast('接口草稿已保存');
      } catch (err) {
        ctx.showError(err);
      }
    }

    async function scaffold() {
      const btn = root.querySelector('[data-action="scaffold"]');
      const force = Boolean(btn && btn.getAttribute('data-force') === '1');
      if (force && !window.confirm('重新生成会覆盖现有初版代码框架，继续？')) return;
      const result = await ctx.runJob({
        label: '正在生成代码框架',
        start: () => api('/api/v2/project/scaffold', { method: 'POST', body: { project: ctx.id, force } }),
      });
      if (!result) return;
      await ctx.refresh();
      const latest = (ctx.data() && ctx.data().scaffold) || (result.scaffold || result) || {};
      const count = scaffoldFileCount(latest);
      if (latest.status === 'pr_open' && Number(latest.pr)) showToast('已生成 ' + count + ' 个文件并推送 PR #' + Number(latest.pr));
      else if (latest.status === 'merged') showToast('已生成并合并 ' + count + ' 个文件');
      else showToast('已生成 ' + count + ' 个文件并推送到 main');
    }

    const actions = { scaffold, generate, refine, confirm, save };
    root.querySelectorAll('[data-action]').forEach((btn) => {
      const action = btn.getAttribute('data-action');
      if (!actions[action]) return;
      btn.addEventListener('click', () => actions[action]());
    });
  }

  return { html, bind };
}
