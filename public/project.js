import { api, esc, normalizeStep, unlockedSteps, pollJob, STEPS, showToast, downloadText, fileName } from './lib.js';
import { projectMarkdown } from './export.js';
import { createClarifyStep } from './clarify.js';
import { createFrameworkStep } from './framework.js';
import { createArchitectureStep } from './architecture.js';
import { createProgressStep } from './progress.js';
import { createTeamPanel } from './team.js';
import { runtimeHTML,runtimeTargets } from './runtime.js';
import {bindCheckForm,checkHistoryHTML} from './checks.js';
import {bindDeliveryJobs,deliveryStageLabel} from './delivery-jobs.js';
import {agentHTML,agentView,bindAgent,connectAgent,paintAgentProgress} from './agent.js';
import {boardHTML,bindBoard} from './board.js';
import {overviewHTML} from './overview.js';
import {openChangeHistory} from './change-history.js';
import {openPullTarget,scaffoldDelivery} from './scaffold.js';

function stepStatus(data, key) {
  if (!data) return '';
  if (key === 'clarify') {
    const c = data.clarify || {};
    if (c.status === 'confirmed') return '需求已确认';
    if (c.summary) return '待确认';
    return c.questions?.length ? '待回答' : '待澄清';
  }
  if (key === 'framework') {
    const f = data.framework || {};
    if (f.status === 'confirmed') return '功能已确认';
    return f.status === 'draft' ? '草稿' : '待建立';
  }
  if (key === 'architecture') {
    const a = data.architecture || {};
    if (a.status === 'confirmed') return '接口已确认';
    return a.status === 'draft' ? '草稿' : '待定义接口';
  }
  return '';
}

function stepNav(data, step, unlocked, busy, visible = true) {
  return '<div class="project-steps" role="group" aria-label="项目阶段">' + STEPS.map((meta) => {
    const current = visible && step === meta.key;
    const available = unlocked.includes(meta.key);
    const status = available ? stepStatus(data, meta.key) : '待解锁';
      return '<button type="button" data-step="' + meta.key + '"' +
      (current ? ' aria-current="step"' : '') + (available && !busy ? '' : ' disabled') + '>' +
      '<span>' + meta.label + '</span>' + (status ? '<small>' + esc(status) + '</small>' : '') + '</button>';
  }).join('') + '</div>';
}

export async function mount(root, ctx) {
  const id = ctx.id;
  const S = {
    id,
    data: null,
    runtime: ctx.params?.get('view') === 'runtime',
    runtimeState: {},
    board: ctx.params?.get('view') === 'board',
    boardState: {selected:ctx.params?.get('task')||'',planOpen:ctx.params?.has('plan'),planKey:ctx.params?.get('plan')||'',
      affected:ctx.params?.get('affected')==='1'},
    overview: !ctx.params?.has('step') || ctx.params?.get('view') === 'overview',
    agent: { reply: '', suggestions: [], proposal: null, busy: false,focusApproval:ctx.params?.get('approval')||'' },
    settings: null,
    step: null,
    job: null,
    error: null,
    panel: '',
    progressView: ['workspace', 'code'].includes(ctx.params?.get('view')) ? ctx.params.get('view') : 'tasks',
    taskEdits: new Map(),
    taskFilter: ctx.params?.get('tasks') === 'blocked' ? 'blocked' : 'all',
  };
  let destroyed = false;
  let connection;
  let initialDeliveryJobs,settingsRequest;
  const teamVisitKey='weft:team-reviewed:'+id;
  let teamVisited=false;
  try { teamVisited=!ctx.auth.user&&localStorage.getItem(teamVisitKey)==='1'; } catch { /* storage unavailable */ }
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

  function allowedKeys() {
    return unlockedSteps(S.data && S.data.project ? S.data.project.step : 'clarify').map((s) => s.key);
  }

  function syncUrl() {
    if (!S.step) return;
    if (S.board && !S.panel) {
      const params=new URLSearchParams({view:'board'});
      if(S.boardState.selected&&S.boardState.selected!=='new')params.set('task',S.boardState.selected);
      if(S.boardState.planKey)params.set('plan',S.boardState.planKey);
      if(S.boardState.affected)params.set('affected','1');
      history.replaceState(null,'','#/p/'+encodeURIComponent(id)+'?'+params);
      return;
    }
    if (S.runtime && !S.panel) {
      const params=new URLSearchParams({view:'runtime'});
      const target=S.runtimeState.requested;
      if(target&&S.runtimeState.selection==='pr:'+target.number+':'+target.headSha){
        params.set('pr',target.number);
        params.set('commit',target.headSha);
      }else if(S.runtimeState.staleLink){
        params.set('pr',S.runtimeState.staleLink.pr);
        params.set('commit',S.runtimeState.staleLink.commit);
      }
      try { history.replaceState(null, '', '#/p/' + encodeURIComponent(id) + '?'+params); } catch { /* ignore */ }
      return;
    }
    if (S.overview && !S.panel) {
      const params=new URLSearchParams({view:'overview'});
      if(S.agent.focusApproval)params.set('approval',S.agent.focusApproval);
      try { history.replaceState(null, '', '#/p/' + encodeURIComponent(id) + '?'+params); } catch { /* ignore */ }
      return;
    }
    const next = '#/p/' + encodeURIComponent(id) + '?step=' + S.step +
      (S.step === 'progress' && S.taskFilter === 'blocked' ? '&tasks=blocked' : '') +
      (S.step === 'progress' && S.progressView !== 'tasks' ? '&view=' + encodeURIComponent(S.progressView) : '');
    try { history.replaceState(null, '', next); } catch { /* ignore */ }
  }

  function goStep(key) {
    if (destroyed || S.job || (S.step === key && !S.panel && !S.overview && !S.runtime && !S.board) || !allowedKeys().includes(key)) return;
    stopAgentConnection();
    S.step = key;
    if(key==='progress')loadRepositorySettings();
    S.agent.focus = key;
    S.board = false;
    S.runtime = false;
    S.overview = false;
    S.panel = '';
    S.error = null;
    syncUrl();
    paint();
    window.scrollTo(0, 0);
    root.querySelector('[aria-current="step"]')?.focus({ preventScroll: true });
  }

  function goOverview() {
    if (destroyed || S.job || (S.overview && !S.panel && !S.runtime && !S.board)) return;
    S.board = false;
    S.runtime = false;
    S.overview = true;
    S.panel = '';
    S.error = null;
    syncUrl();
    paint();
    window.scrollTo(0, 0);
    root.querySelector('[data-overview]')?.focus({ preventScroll: true });
    startAgentConnection();
  }

  function goBoard(affected=false,task='') {
    if(destroyed||S.job)return;
    stopAgentConnection();
    if(affected||task)S.boardState={selected:task,affected};
    S.board=true;S.overview=false;S.runtime=false;S.panel='';S.error=null;syncUrl();paint();
    root.querySelector('[data-board-open]')?.focus();
  }

  function goRuntime(target, {verified=false}={}) {
    if (destroyed || S.job || S.runtimeState.busy) return;
    stopAgentConnection();
    if(target?.pr&&/^[a-f0-9]{40}$/.test(target.commit||'')){
      const live=verified?target:openPullTarget(S.data,target.pr,target.commit);
      S.runtimeState.staleLink=live?null:{pr:target.pr,commit:target.commit};
      S.runtimeState.requested=live?{number:live.pr,head:live.branch,headSha:live.commit}:null;
      S.runtimeState.selection=live?'pr:'+live.pr+':'+live.commit:'';
    }else if(target?.branch){
      S.runtimeState.selection='branch:'+target.branch;
      S.runtimeState.staleLink=null;
    }
    S.board = false;
    S.runtime = true;
    S.panel = '';
    S.error = null;
    syncUrl();
    paint();
    window.scrollTo(0, 0);
    if (S.data.workspace?.enabled) void runtimeAction('refresh');
    root.querySelector('[data-web-runtime]')?.focus({ preventScroll: true });
  }

  async function runtimeAction(action) {
    const state = S.runtimeState;
    if (state.busy) return;
    if (state.staleLink && ['start','restart'].includes(action)) return;
    const selection=runtimeTargets(S.data,state);
    const key=root.querySelector('[data-runtime-target]')?.value||selection.selected;
    const target=selection.targets.get(key);
    if(key&&['start','restart'].includes(action))state.selection=key;
    state.busy = true;
    state.activity=action==='restart'||action==='start'?'正在准备 Web 预览…':'';
    state.error = '';
    paint();
    const path = '/api/v2/project/workspace/preview';
    const query = '?id=' + encodeURIComponent(id);
    try {
      if (action === 'enable'||action==='sync') {
        const result = await api('/api/v2/project/workspace'+(action==='sync'?'/sync':''), { method: 'POST', body: { project: id }, timeout: 120000 });
        S.data.workspace = result.workspace;
        showToast(action==='sync'?'工作区同步已完成':'工作区已启用');
      } else if(action==='restart'||action==='start'){
        const {job}=await api(path,{method:'POST',signal:ctx.signal,body:{project:id,branch:target?.branch,pr:target?.pr,commit:target?.commit,
          replace:action==='restart',background:true}});
        await pollJob(job.id,{signal:ctx.signal,timeout:540000});
        state.preview=(await api(path+query,{signal:ctx.signal})).preview;
        initialDeliveryJobs=null;
      } else {
        const result = await api(path + query, { method: action === 'stop' ? 'DELETE' : 'GET' });
        state.preview = result.preview;
      }
    } catch (error) {
      state.error = error.message;
      if((action==='enable'||action==='sync')&&error.data?.workspace) S.data.workspace=error.data.workspace;
      if(action==='restart'){
        try{state.preview=(await api(path+query,{signal:ctx.signal})).preview;}catch{}
      }
      if(action==='start'||action==='restart')initialDeliveryJobs=null;
    } finally {
      state.busy = false;
      state.activity='';
      if(!destroyed)paint();
    }
  }

  function openReview(pr){
    if(S.job||!allowedKeys().includes('progress'))return;
    S.progressView='code';
    if(S.step==='progress'&&!S.overview&&!S.runtime&&!S.board&&!S.panel){syncUrl();paint();}
    else goStep('progress');
    const card=root.querySelector('.pr-card[data-pr="'+Number(pr)+'"]');
    const receipt=root.querySelector('[data-merged-pr="'+Number(pr)+'"]');
    if(card)card.querySelector('.pr-title')?.focus();
    else if(receipt){receipt.closest('details').open=true;receipt.querySelector('a')?.focus();}
    else showToast('该 PR 已不在当前审核列表中。');
  }

  function stepCtx() {
    return {
      id: S.id,
      signal:ctx.signal,
      data: () => S.data,
      replaceData: (data) => { S.data = data; },
      settings: () => S.settings,
      workspaceAdmin: () => ctx.auth.workspaceAdmin,
      job: () => S.job,
      progressView: () => S.progressView,
      taskEdits: () => S.taskEdits,
      setProgressView: (value) => { S.progressView = value; syncUrl(); paint(); root.querySelector('[data-progress-view]')?.focus(); },
      closeTeam: () => {
        if(S.panel==='onboarding'){
          teamVisited=true;
          if(!ctx.auth.user){
            try { localStorage.setItem(teamVisitKey, '1'); } catch { /* storage unavailable */ }
          }else{
            api('/api/v2/project/team/acknowledge',{method:'POST',signal:ctx.signal,body:{project:id}})
              .then(({access})=>{if(S.data?.access)S.data.access.teamReviewed=access.teamReviewed;}).catch(()=>{});
          }
        }
        S.panel = '';
        paint();
        root.querySelector('[aria-current="step"],[aria-current="page"]')?.focus();
        void connection?.refresh().catch(()=>{});
      },
      taskFilter: () => S.taskFilter,
      setTaskFilter: (value) => { S.taskFilter = value; syncUrl(); },
      repaint: () => paint(),
      refresh: async () => {
        await loadData();
        paint();
      },
      goStep,
      goOverview,
      openApproval:approvalId=>{S.agent.focusApproval=approvalId;goOverview();},
      openPreview:target=>goRuntime(target,{verified:true}),
      runJob: async ({ label, start, timeout = 360000 }) => {
        if (S.job) return null;
        S.job = { label, elapsed: 0 };
        S.error = null;
        paint();
        try {
          const res = await start();
          const jobId = res && res.job && res.job.id;
          if (!jobId) throw new Error('没有拿到 AI 任务');
          const job = await pollJob(jobId, {
            timeout,
            signal: ctx.signal,
            onTick: (elapsed,job) => {
              const el = root.querySelector('#job-elapsed');
              if (el) el.textContent = [deliveryStageLabel(job.stage),Math.round(elapsed/1000)+'s'].filter(Boolean).join(' · ');
            },
          });
          S.job = null;
          if(job.result?.deliveryRecord){
            await loadData();
            showToast('已恢复交付状态，可在交付作业记录中查看。');
            paint();
            return null;
          }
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
    if (S.panel) return createTeamPanel(c, { firstVisit: S.panel === 'onboarding' });
    if (S.data.access.role !== 'owner' && (S.step === 'clarify' || S.step === 'architecture')) {
      const stage = S.data[S.step];
      return {
        html: () => '<section class="focus-readonly"><p>' + (S.step === 'clarify' ? '需求讨论由项目负责人维护' : '接口与技术决策由项目负责人维护') + '</p><pre>' +
          esc(S.step === 'clarify' ? (stage.summary?.goal || S.data.project.idea) :
            [...(S.data.framework.interfaces || []).map((item) => (item.method || 'GET') + ' ' + item.path + ' · ' + item.name), ...stage.layers.map((layer) => layer.name + ' · ' + layer.responsibility), ...stage.decisions.map((decision) => decision.question + ' · ' + decision.choice)].join('\n') || '暂无设计内容') + '</pre></section>',
        bind: () => {},
      };
    }
    if (S.step === 'framework') return createFrameworkStep(c);
    if (S.step === 'architecture') return createArchitectureStep(c);
    if (S.step === 'progress') return createProgressStep(c);
    return createClarifyStep(c);
  }

  function paint() {
    if (destroyed) return;
    const chatView=agentView(root);
    runStepCleanup();
    const jobHTML = S.job
      ? '<div class="job-line" id="job-line"><span class="job-dot" aria-hidden="true"></span>' +
        '<span id="job-label">' + esc(S.job.label) + '</span>' +
        '<span class="job-elapsed" id="job-elapsed"></span></div>'
      : '';
    const errorHTML = S.error
      ? '<p class="inline-error page-error" role="alert">' + esc(S.error) + '</p>'
      : '';
    const { project, github } = S.data;
    const { localPath } = project;
    const fullName = github?.fullName;
    const repoLink = fullName
      ? '<a class="project-repo" href="https://github.com/' + fullName.split('/').map(encodeURIComponent).join('/') +
        '" target="_blank" rel="noopener">' + esc(fullName) + ' <span aria-hidden="true">↗</span></a>'
      : '';
    const localPathHTML = localPath && S.data.access.role === 'owner' && !S.panel
      ? '<span class="project-bar-path mono">本地目录 <code>' + esc(localPath) + '</code>' +
          '<button type="button" class="btn btn--link" data-copy-local-path>复制</button></span>'
      : '';
    root.innerHTML = '<div class="view project-view">' +
      '<header class="project-heading"><div class="project-heading-info">' +
        '<h1>' + esc(project.name || '未命名项目') + '</h1>' +
        '<div class="project-meta">' + (project.archived ? '<span>已归档</span>' : '') + repoLink + localPathHTML + '</div>' +
      '</div>' + (S.panel ? '' : '<details class="row-menu project-menu"><summary aria-label="项目操作">⋯</summary><div class="row-menu-list">' +
        '<button type="button" data-team-open>团队与权限</button>' +
        '<a href="#/search?project='+encodeURIComponent(project.id)+'">搜索本项目</a>' +
        '<button type="button" data-export-project>导出 Markdown</button>' +
        (S.data.access.role === 'owner' ? '<button type="button" data-delete-local>删除 Weft 项目</button>' : '') +
        (S.data.access.role === 'owner' && github?.fullName ? '<button type="button" class="is-danger" data-delete-repository>删除 GitHub 仓库</button>' : '') +
        (S.data.access.role === 'owner' ? '<button type="button" data-archive-project>' + (project.archived ? '恢复项目' : '归档项目') + '</button>' : '') +
      '</div></details>') + '</header>' + (S.panel ? '' : '<div class="project-navigation" role="group" aria-label="项目导航">' +
        '<div class="project-primary-nav"><button type="button" data-overview' + (S.overview && !S.runtime && !S.board ? ' aria-current="page"' : '') + '>智能体</button>' +
        '<button type="button" data-web-runtime' + (S.runtime ? ' aria-current="page"' : '') + '>Web 运行</button><button type="button" data-board-open' + (S.board ? ' aria-current="page"' : '') + '>协作看板</button></div>' +
        stepNav(S.data, S.step, allowedKeys(), Boolean(S.job), !S.overview && !S.runtime && !S.board) + '</div>') +
      jobHTML + errorHTML +
      (S.board && !S.panel ? '<div id="board-root">' + boardHTML(S.data,S.boardState) + '</div>' : S.runtime && !S.panel ? '<div id="runtime-root">' + runtimeHTML(S.data, S.runtimeState) + '</div>' : S.overview && !S.panel ? '<section id="overview-root">' + overviewHTML(S.data,{...S.agent,teamVisited},agentHTML(S.agent,S.data)) + '</section>' : '<section class="step-root" id="step-root"></section>') + '</div>';
    root.querySelector('[data-overview]')?.addEventListener('click', goOverview);
    root.querySelector('[data-board-open]')?.addEventListener('click',()=>goBoard());
    root.querySelector('[data-web-runtime]')?.addEventListener('click', goRuntime);
    root.querySelectorAll('[data-step]').forEach((button) => {
      button.addEventListener('click', () => goStep(button.dataset.step));
    });
    root.querySelector('[data-team-open]')?.addEventListener('click', () => {
      S.panel = 'team';
      S.error = null;
      paint();
      root.querySelector('[data-team-close]')?.focus();
    });
    root.querySelector('[data-delete-local]')?.addEventListener('click', async (event) => {
      if (!window.confirm('永久删除此 Weft 项目、项目工作区、任务与审核记录？GitHub 仓库会保留。此操作无法撤销。')) return;
      const confirmation = window.prompt('输入项目名称以确认删除：' + project.name);
      if (confirmation !== project.name) { showToast('项目名称不匹配，未删除', 'bad'); return; }
      event.currentTarget.disabled = true;
      try {
        await api('/api/v2/project/delete', { method: 'DELETE', body: { id: S.id } });
        ctx.navigate('#/');
        showToast('Weft 项目和工作区已删除');
      } catch (err) { S.error = err.message; paint(); }
    });
    root.querySelector('[data-delete-repository]')?.addEventListener('click', async (event) => {
      const fullName = github.fullName;
      if (!window.confirm('将从 GitHub 永久删除仓库 ' + fullName + '。这会影响所有协作者，GitHub 仓库无法从 Weft 恢复。')) return;
      const confirmation = window.prompt('输入仓库全名以确认删除：' + fullName);
      if (confirmation !== fullName) { showToast('仓库名称不匹配，未删除', 'bad'); return; }
      event.currentTarget.disabled = true;
      try {
        await api('/api/v2/project/github/repository', { method: 'DELETE', body: { project: S.id } });
        await loadData();
        paint();
        showToast('GitHub 仓库已删除，Weft 项目仍保留');
      } catch (err) { S.error = err.message; paint(); }
    });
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
    const exportBtn = root.querySelector('[data-export-project]');
    if (exportBtn) {
      exportBtn.addEventListener('click', () => {
        const md = projectMarkdown(S.data);
        if (!md) return;
        downloadText(fileName(S.data.project.name || '项目') + '.md', md);
        showToast('已导出 Markdown');
      });
    }
    const archiveBtn = root.querySelector('[data-archive-project]');
    if (archiveBtn) {
      archiveBtn.addEventListener('click', async () => {
        const archived = !project.archived;
        if (archived && !window.confirm('归档后可在工作台的「归档」里恢复，归档期间暂停 GitHub 同步。')) return;
        archiveBtn.disabled = true;
        try {
          await api('/api/v2/project/archive', { method: 'POST', body: { id: S.id, archived } });
          if (destroyed) return;
          showToast(archived ? '项目已归档' : '项目已恢复');
          if (archived) ctx.navigate('#/');
          else { await loadData(); paint(); }
        } catch (err) {
          archiveBtn.disabled = false;
          S.error = err.message;
          paint();
        }
      });
    }
    if(S.board&&!S.panel){
      bindBoard(root.querySelector('#board-root'),S.data,S.boardState,{
        signal:ctx.signal,initialDeliveryJobs,
        paint:()=>{syncUrl();paint();return root.querySelector('#board-root');},
        save:data=>{S.data=data;initialDeliveryJobs=null;S.error=null;if(S.boardState.selected==='new')S.boardState.selected='';syncUrl();paint();},
        error:message=>showToast(message,'bad'),
      });
      return;
    }
    if (S.runtime && !S.panel) {
      bindDeliveryJobs(root,S.data.project.id,S.data.access,{
        signal:ctx.signal,
        readInitial:()=>{const rows=initialDeliveryJobs;initialDeliveryJobs=null;return rows;},
        refresh:data=>{S.data=data;initialDeliveryJobs=null;},
      });
      const panel=root.querySelector('[data-runtime-checks]');
      const picker=root.querySelector('[data-runtime-target]');
      const targets=runtimeTargets(S.data,S.runtimeState);
      const target=()=>targets.targets.get(picker?.value)||{};
      let historyRequest=0;
      const refreshChecks=async()=>{
        if(!panel)return;
        const request=++historyRequest;
        const history=panel.querySelector('[data-check-history]');
        const query=new URLSearchParams({project:id,limit:'10'});
        const {branch,commit}=target();
        if(commit)query.set('commit',commit);
        else if(branch)query.set('branch',branch);
        const owner=S.data.access.role==='owner';
        history.textContent='正在读取检查记录…';
        try{
          const {checks}=await api('/api/v2/project/checks?'+query,{signal:ctx.signal,timeout:12000,retryRead:true});
          if(panel.isConnected&&request===historyRequest)history.innerHTML=checkHistoryHTML(checks,id,owner);
        }catch(e){if(panel.isConnected&&request===historyRequest&&!ctx.signal?.aborted)history.textContent=e.message;}
      };
      if(panel){
        void refreshChecks();
        bindCheckForm(panel,{project:id,target:()=>{const {branch,commit,pr}=target();return {branch,commit,pr};},signal:ctx.signal,refresh:refreshChecks});
      }
      picker?.addEventListener('change',event=>{
        S.runtimeState.selection=event.target.value;
        const {pr,branch,commit}=target();
        if(pr)S.runtimeState.requested={number:pr,head:branch,headSha:commit};
        syncUrl();
        if(S.runtimeState.staleLink){
          S.runtimeState.staleLink=null;
          S.runtimeState.error='';
          syncUrl();
          paint();
          root.querySelector('[data-runtime-target]')?.focus();
          return;
        }
        const restart=root.querySelector('[data-runtime-action="restart"]');
        if(restart)restart.textContent=targets.current!==event.target.value?'切换版本并运行':target().pr?'重新运行此提交':'运行最新代码';
        void refreshChecks();
      });
      root.querySelectorAll('[data-runtime-action]').forEach(button => {
        button.onclick = () => void runtimeAction(button.dataset.runtimeAction);
      });
      return;
    }
    if (S.overview && !S.panel) {
      const overviewRoot = root.querySelector('#overview-root');
      bindAgent(overviewRoot,S.agent,S.data,{view:chatView,signal:ctx.signal,refresh:async()=>connection?.refresh(),
        error:message=>showToast(message,'bad'),notify:showToast,openTask:task=>goBoard(false,task),openPreview:goRuntime,
        openReview});
      overviewRoot.querySelector('[data-scaffold-review]')?.addEventListener('click',()=>{
        const target=scaffoldDelivery(S.data)?.target;
        if(target)openReview(target.pr);
      });
      overviewRoot.querySelector('[data-scaffold-preview]')?.addEventListener('click',()=>{
        const target=scaffoldDelivery(S.data)?.target;
        if(target)goRuntime(target);
      });
      overviewRoot.querySelector('[data-affected-work]')?.addEventListener('click',()=>goBoard(true));
      overviewRoot.querySelectorAll('[data-open-stage]').forEach(b=>b.onclick=()=>goStep(b.dataset.openStage));
      overviewRoot.querySelector('[data-team-review]')?.addEventListener('click',()=>{S.panel='onboarding';paint();root.querySelector('[data-team-close]')?.focus();});
      overviewRoot.querySelector('[data-scaffold-team]')?.addEventListener('click',()=>{S.panel='team';paint();root.querySelector('[data-team-repo]')?.focus();});
      overviewRoot.querySelectorAll('[data-history-rev]').forEach(b=>b.onclick=()=>{
        const rev=Number(b.dataset.historyRev),expectedRev=S.data.delivery?.rev;
        const canRestore=S.data.access.role==='owner'&&rev!==expectedRev&&!S.data.project.archived;
        openChangeHistory({project:id,rev,signal:ctx.signal,restore:canRestore?async()=>{
          S.data=await api('/api/v2/project/history',{method:'POST',body:{project:id,rev,expectedRev},signal:ctx.signal});
          paint();
        }:undefined});
      });
      overviewRoot.querySelectorAll('[data-delivery-view]').forEach(button => {
        button.onclick = () => {
          if (S.job) return;
          const view = button.dataset.deliveryView;
          if (view === 'runtime') return goRuntime();
          S.progressView = view;
          goStep('progress');
        };
      });
      overviewRoot.querySelector('[data-generate-scaffold]')?.addEventListener('click', async (event) => {
        if (event.currentTarget.disabled) return;
        const proceed = window.confirm('Weft 将按开发基线生成初版 Web 框架，并创建待审核的 GitHub PR。如果仓库还没有提交，Weft 会先用一份固定的 README 初始化默认分支。是否继续？');
        if (!proceed) return;
        const c = stepCtx();
        const result = await c.runJob({ label: 'AI 正在生成初步框架并创建 PR', start: () =>
          api('/api/v2/project/scaffold', { method: 'POST', body: { project: id }, timeout: 240000 }) });
        if (result?.scaffold) {
          await loadData();
          showToast('初版框架 PR #'+result.scaffold.pr+' 已创建，可在代码审核中查看差异和运行检查。');
          paint();
        }
      });
      return;
    }
    const stepRoot = root.querySelector('#step-root');
    let step;
    try {
      step = createStep();
    } catch (err) {
      stepRoot.innerHTML = '<div class="pane"><p class="empty-line">页面渲染失败。</p><p class="inline-error">' + esc(err.message) + '</p></div>';
      return;
    }
    const reopen = !S.panel && S.data.access.role === 'owner' && !S.data.project.archived &&
      ['clarify', 'framework', 'architecture'].includes(S.step) && S.data[S.step]?.status === 'confirmed';
    stepRoot.innerHTML = (!S.panel ? '<div class="stage-actions"><button type="button" class="btn btn--text" data-stage-agent' +
      (S.job ? ' disabled' : '') + '>与智能体讨论此阶段</button>' +
      (reopen ? '<button type="button" class="btn" data-reopen-stage' + (S.job ? ' disabled' : '') + '>重新编辑</button>' : '') + '</div>' : '') + step.html();
    stepRoot.querySelector('[data-stage-agent]')?.addEventListener('click', goOverview);
    stepRoot.querySelector('[data-reopen-stage]')?.addEventListener('click', async event => {
      if (!window.confirm('重新开启后，本阶段及已确认的下游设计将待重新确认，已有任务和 PR 会保留。继续吗？')) return;
      event.currentTarget.disabled = true;
      try {
        S.data = await api('/api/v2/project/reopen-stage', { method: 'POST', body: { project: id, stage: S.step } });
        S.error = null;
      } catch (error) { S.error = error.message; }
      paint();
    });
    step.bind(stepRoot);
    const bars = stepRoot.querySelectorAll('.pane-actions, .pane-footer');
    if (bars.length) bars[bars.length - 1].classList.add('is-sticky');
  }

  function loadRepositorySettings(){
    if(settingsRequest||S.settings||S.data?.github||!ctx.auth.workspaceAdmin)return;
    settingsRequest=api('/api/v2/settings',{signal:ctx.signal,timeout:8000}).then(settings=>{
      S.settings=settings;
      if(!destroyed&&S.step==='progress'&&!S.overview&&!S.runtime&&!S.board&&!S.panel){
        root.querySelector('#github-card')?.dispatchEvent(new Event('weft:settings'));
      }
    }).catch(()=>{}).finally(()=>{settingsRequest=null;});
  }

  async function loadData() {
    const data = await api('/api/v2/project?id=' + encodeURIComponent(id), { signal: ctx.signal,timeout:12000,retryRead:true });
    if (!data || !data.project) throw new Error('项目不存在');
    S.data = data;
    initialDeliveryJobs = data.deliveryJobs;
    const requested = S.step || ctx.params?.get('step');
    if (!S.dataLoaded) S.overview = !ctx.params?.has('step') || ctx.params?.get('view') === 'overview';
    const wanted = requested ? normalizeStep(requested) : normalizeStep(data.project.step);
    const unlocked = allowedKeys();
    S.step = unlocked.includes(wanted) ? wanted : normalizeStep(data.project.step);
    if (!unlocked.includes(S.step)) S.step = 'clarify';
    S.dataLoaded = true;
  }

  await loadData();
  if (destroyed) return;
  if(S.runtime){
    const pr=Number(ctx.params?.get('pr')),commit=ctx.params?.get('commit');
    const target=Number.isSafeInteger(pr)&&pr>0&&/^[a-f0-9]{40}$/.test(commit||'')?openPullTarget(S.data,pr,commit):null;
    if(target){
      S.runtimeState.requested={number:pr,head:target.branch,headSha:commit};
      S.runtimeState.selection='pr:'+pr+':'+commit;
    }else if(Number.isSafeInteger(pr)&&pr>0&&/^[a-f0-9]{40}$/.test(commit||'')){
      S.runtimeState.staleLink={pr,commit};
    }
  }
  ctx.setTitle(S.data.project.name || '项目');
  ctx.setHeader('<div class="header-inner header-inner--project">' +
    '<a class="back-link" href="#/">← 工作台</a><span class="header-spacer"></span>' +
    (ctx.auth.user ? '<span class="header-user">@' + esc(ctx.auth.user.login) + '</span><button class="header-link" type="button" data-logout>退出</button>' : '') +
    '<button class="theme-toggle" data-theme-toggle aria-label="切换深色模式" title="切换深色模式"></button></div>');
  if (!S.data.project.archived) {
    try {
      localStorage.setItem('weft:last-project', id);
    } catch { /* storage unavailable */ }
  }
  syncUrl();
  try {
    const notice = sessionStorage.getItem('loom:notice');
    if (notice) { sessionStorage.removeItem('loom:notice'); showToast(notice, 'bad'); }
  } catch { /* ignore */ }
  paint();
  if(S.step==='progress'&&!S.overview&&!S.runtime&&!S.board)loadRepositorySettings();
  function stopAgentConnection(){
    connection?.close();
    connection=null;
  }
  function startAgentConnection(){
    if(connection||destroyed)return;
    connection=connectAgent(id,S.agent,{
      signal:ctx.signal,
      change:()=>{
        if(destroyed||!S.overview||S.runtime||S.board||S.panel||S.job)return;
        const active=document.activeElement;
        const typing=active?.matches('#overview-root input,#overview-root textarea');
        const pending=S.agent.snapshot?.run?.status;
        if(typing&&['waiting_user','waiting_approval'].includes(pending)&&active.closest('.agent-pending'))return;
        if(S.agent.snapshot?.project?.project &&
          String(S.agent.snapshot.project.project.updatedAt)>=String(S.data.project.updatedAt))S.data=S.agent.snapshot.project;
        const start=typing?active.selectionStart:null,end=typing?active.selectionEnd:null;
        paint();
        if(S.agent.focusApproval&&S.agent.focusApproval===S.agent.snapshot?.pending?.approvals?.[0]?.id){
          const card=root.querySelector('[data-approval-card]');
          card?.focus({preventScroll:true});
          card?.scrollIntoView({block:'nearest'});
          S.agent.focusApproval='';
          syncUrl();
        }
        if(typing&&active.name==='message'){
          const field=root.querySelector('[data-agent-send] textarea');
          field?.focus({preventScroll:true});if(start!=null)field?.setSelectionRange(start,end);
        }
      },
      progress:frame=>paintAgentProgress(root,S.agent,frame),
      error:message=>showToast(message,'bad'),
    });
  }
  if(S.overview&&!S.board&&!S.runtime)startAgentConnection();
  if (S.runtime && S.data.workspace?.enabled) void runtimeAction('refresh');
}
