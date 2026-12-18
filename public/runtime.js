import { esc } from './lib.js';
import {deliveryJobsPanel} from './delivery-jobs.js';
import {checkFormHTML} from './checks.js';

const fullSha=/^[a-f0-9]{40}$/;
const prKey=(pr,commit)=>'pr:'+pr+':'+commit;
export function runtimeTargets(data,state={}){
  const branches=[...new Set([data.workspace?.branch,data.github?.defaultBranch,data.scaffold?.branch,
    ...(data.github?.branches||[]).map(row=>row.name),state.preview?.branch].filter(Boolean))];
  const targets=new Map(branches.map(branch=>['branch:'+branch,{branch,label:branch}]));
  for(const row of [...(data.github?.pulls||[]).filter(p=>p.state==='open'),state.requested,state.preview?.pr?{
    number:state.preview.pr,head:state.preview.branch,headSha:state.preview.commit,
  }:null]){
    if(!Number.isSafeInteger(row?.number)||row.number<1||!fullSha.test(row.headSha||''))continue;
    const key=prKey(row.number,row.headSha);
    targets.set(key,{pr:row.number,commit:row.headSha,branch:row.head,label:'PR #'+row.number+' · '+row.head+' · '+row.headSha.slice(0,8)});
  }
  const preview=state.preview;
  const current=preview?.pr?prKey(preview.pr,preview.commit):'branch:'+preview?.branch;
  const selected=targets.has(state.selection)?state.selection:targets.has(current)?current:targets.keys().next().value;
  return {targets,selected,current};
}

export function runtimeHTML(data, state = {}) {
  const owner = data.access?.role === 'owner'&&!data.project?.archived;
  const enabled = data.workspace?.enabled;
  const preview = state.preview;
  const {targets,selected,current}=runtimeTargets(data,state);
  const chosenTarget=state.staleLink?null:targets.get(selected);
  const url = typeof preview?.url === 'string' && /^\/p\/[\w-]+\/[\w-]{40,50}\/$/.test(preview.url)
    ? preview.url : '';
  const running = preview?.running && url;
  const branch=data.github?.branches?.find(branch=>branch.name===preview?.branch);
  const synced=data.workspace?.branch===preview?.branch&&data.workspace?.remoteSha;
  const latest=(synced&&Date.parse(data.workspace.syncedAt)>=(Date.parse(data.github?.syncedAt)||0)?synced:branch?.sha)||synced;
  const pr=preview?.pr&&data.github?.pulls?.find(row=>row.number===preview.pr&&row.state==='open');
  const stale=Boolean(running&&preview.commit&&(preview.pr?pr?.headSha&&pr.headSha!==preview.commit:latest&&!preview.commit.startsWith(latest)));
  const switching=Boolean(running&&selected&&selected!==current);
  const disabled = state.busy ? ' disabled' : '';
  const action = (key, label, primary = false, unavailable = false) => '<button type="button" class="btn' + (primary ? ' btn--primary' : '') +
    '" data-runtime-action="' + key + '"' + (unavailable?' disabled':disabled) + '>' + label + '</button>';
  const picker=owner&&(enabled||chosenTarget?.pr||state.staleLink)?'<label>运行目标<select data-runtime-target' + disabled + '>' +
    (state.staleLink?'<option value="" disabled selected>请选择当前版本</option>':'')+
    (targets.size?[...targets]:[['',{label:'工作区当前分支'}]]).map(([key,target]) => '<option value="' + esc(key) + '"' +
      (!state.staleLink&&key === selected ? ' selected' : '') + '>' + esc(target.label) + '</option>').join('') + '</select></label>':'';
  return '<section class="pane runtime-pane"><header class="focus-panel-head"><div><span class="eyebrow">验证与交付</span><h2>Web 运行</h2></div>' +
    '<span class="overview-status" role="status">' + (state.busy ? esc(state.activity||'处理中') : running ? '运行中' : '未运行') + '</span></header>' +
    '<p>在隔离环境中运行 GitHub 分支或 PR 的代码。版本变更后需重新运行，当前页面继续使用原提交。</p>' +
    (enabled&&data.workspace?.message?'<p class="runtime-sync" role="status">'+esc(data.workspace.message)+'</p>':'')+
    (state.error ? '<p class="inline-error" role="alert">' + esc(state.error) + '</p>' : '') +
    (state.staleLink?'<p class="inline-error" role="alert">找不到链接中的 PR 提交。请从代码审核重新打开，或选择其他运行目标。</p>':'')+
    '<div class="runtime-controls">' + picker +
    (enabled ? (owner ? (running ? action('restart', switching?'切换版本并运行':preview.pr?'重新运行此提交':'运行最新代码', stale||switching,Boolean(state.staleLink))+action('stop', '停止运行') : action('start', '运行 Web', true,Boolean(state.staleLink)))+action('sync','同步 GitHub') : '') + action('refresh', '刷新状态')
      : data.github && owner ? action('enable', '启用并同步工作区', true) : '') + '</div>' +
    (running ? '<section class="workspace-preview"><div class="workspace-preview-head"><strong>' + (preview.pr?'PR #'+Number(preview.pr)+' · ':'') + esc(preview.branch || data.workspace?.branch || '当前分支') +
      '</strong>'+(preview.commit?' <code>'+esc(preview.commit.slice(0,12))+'</code>':'')+
      (stale?' <span>GitHub 有较新的提交</span>':'')+'</div><iframe title="Web 项目运行预览" sandbox="allow-scripts" referrerpolicy="no-referrer" src="' + esc(url) + '"></iframe></section>'
      : '<p class="overview-empty">' + (!data.github ? '关联 GitHub 仓库后即可配置 Web 运行。'
        : data.project?.archived ? '归档项目无法启动预览。' : !enabled && !owner ? '请等待负责人启用工作区。' : enabled && !owner ? '负责人启动后，团队成员可以在这里查看页面。'
          : !enabled&&chosenTarget?.pr?'启用工作区后，可以运行或检查选中的 PR 提交。'
          : '运行后，页面会显示在这里。') + '</p>') +
    (data.github?'<section class="runtime-checks" data-runtime-checks><h3>隔离检查</h3>'+
      (owner&&enabled&&!state.staleLink?'<p>检查所选运行目标，并记录实际提交。</p>'+checkFormHTML(data.scaffold?.testCommand||'npm test'):'')+
      '<div data-check-history aria-live="polite">正在读取检查记录…</div></section>':'')+
    deliveryJobsPanel+'</section>';
}
