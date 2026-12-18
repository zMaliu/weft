import { esc } from './lib.js';
import {deliveryJobsPanel} from './delivery-jobs.js';
import {checkFormHTML} from './checks.js';

export function runtimeHTML(data, state = {}) {
  const owner = data.access?.role === 'owner'&&!data.project?.archived;
  const enabled = data.workspace?.enabled;
  const preview = state.preview;
  const branches = [...new Set([data.scaffold?.branch, data.workspace?.branch, data.github?.defaultBranch,
    ...(data.github?.branches || []).map(item => item.name)].filter(Boolean))];
  const selected = branches.includes(state.branch)?state.branch:branches[0]||'';
  const url = typeof preview?.url === 'string' && /^\/p\/[\w-]+\/[\w-]{40,50}\/$/.test(preview.url)
    ? preview.url : '';
  const running = preview?.running && url;
  const branch=data.github?.branches?.find(branch=>branch.name===preview?.branch);
  const synced=data.workspace?.branch===preview?.branch&&data.workspace?.remoteSha;
  const latest=(synced&&Date.parse(data.workspace.syncedAt)>=(Date.parse(data.github?.syncedAt)||0)?synced:branch?.sha)||synced;
  const stale=Boolean(running&&preview.commit&&latest&&!preview.commit.startsWith(latest));
  const switching=Boolean(running&&selected&&preview.branch&&selected!==preview.branch);
  const disabled = state.busy ? ' disabled' : '';
  const action = (key, label, primary = false) => '<button type="button" class="btn' + (primary ? ' btn--primary' : '') +
    '" data-runtime-action="' + key + '"' + disabled + '>' + label + '</button>';
  return '<section class="pane runtime-pane"><header class="focus-panel-head"><div><span class="eyebrow">验证与交付</span><h2>Web 运行</h2></div>' +
    '<span class="overview-status">' + (state.busy ? '处理中' : running ? '运行中' : '未运行') + '</span></header>' +
    '<p>在隔离环境中运行所选 GitHub 分支的 npm dev 或 start 脚本。每次启动使用当时的代码快照。</p>' +
    (enabled&&data.workspace?.message?'<p class="runtime-sync" role="status">'+esc(data.workspace.message)+'</p>':'')+
    (state.error ? '<p class="inline-error" role="alert">' + esc(state.error) + '</p>' : '') +
    '<div class="runtime-controls">' +
    (enabled ? (owner ? '<label>目标分支<select data-runtime-branch' + disabled + '>' +
      (branches.length ? branches : ['']).map(branch => '<option value="' + esc(branch) + '"' +
        (branch === selected ? ' selected' : '') + '>' + esc(branch || '工作区当前分支') + '</option>').join('') + '</select></label>' : '') +
      (owner ? (running ? action('restart', switching?'切换分支并运行':'运行最新代码', stale||switching)+action('stop', '停止运行') : action('start', '运行 Web', true))+action('sync','同步 GitHub') : '') + action('refresh', '刷新状态')
      : data.github && owner ? action('enable', '启用并同步工作区', true) : '') + '</div>' +
    (running ? '<section class="workspace-preview"><div class="workspace-preview-head"><strong>' + esc(preview.branch || data.workspace?.branch || '当前分支') +
      '</strong>'+(preview.commit?' <code>'+esc(preview.commit.slice(0,12))+'</code>':'')+
      (stale?' <span>GitHub 有较新的提交</span>':'')+'</div><iframe title="Web 项目运行预览" sandbox="allow-scripts" referrerpolicy="no-referrer" src="' + esc(url) + '"></iframe></section>'
      : '<p class="overview-empty">' + (!data.github ? '关联 GitHub 仓库后即可配置 Web 运行。'
        : data.project?.archived ? '归档项目无法启动预览。' : !enabled && !owner ? '请等待负责人启用工作区。' : enabled && !owner ? '负责人启动后，团队成员可以在这里查看页面。'
          : '运行后，页面会显示在这里。') + '</p>') +
    (data.github?'<section class="runtime-checks" data-runtime-checks><h3>隔离检查</h3>'+
      (owner&&enabled?'<p>运行所选分支的检查命令。结果会记录实际提交，可在代码审核中核对。</p>'+checkFormHTML(data.scaffold?.testCommand||'npm test'):'')+
      '<div data-check-history aria-live="polite">正在读取检查记录…</div></section>':'')+
    deliveryJobsPanel+'</section>';
}
