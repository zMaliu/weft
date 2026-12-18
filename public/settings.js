// v6 设置：GitHub 授权 + 自动同步状态 / 立即同步。
import { api, esc, emptyLine, errorLine, fmtWhen, pollJob, showToast, skeleton } from './lib.js';
import { modelUsageOverview } from './model-usage.js';

function shortError(message) {
  const text = String(message || '操作失败').replace(/\s+/g, ' ').trim();
  if (/bad credentials|invalid.*token|401/i.test(text)) return 'token 无效或已过期。';
  if (/network|fetch|timeout|超时/i.test(text)) return '连接失败，请稍后再试。';
  return text.length > 70 ? text.slice(0, 70) + '…' : text;
}

export async function mountSettings(root, ctx) {
  root.innerHTML = '<div class="view settings-view" id="settings-view">' + skeleton(2) + '</div>';
  const container = root.querySelector('#settings-view');
  let github = null;
  let sync = null;
  let syncing = false;
  let error = null;
  let loaded = false;
  let backup=null;
  let modelUsage=null;
  let usageDays=30;
  let usageLoading=false;
  let usageError='';

  function usageHTML(){
    return '<section class="settings-section" aria-labelledby="settings-usage-title"><div class="settings-head"><h2 class="settings-title" id="settings-usage-title">工作台模型用量</h2></div>'+
      '<p class="settings-note">汇总项目、想法和未归类调用。只有工作台管理员可以查看。</p>'+
      '<label>统计范围 <select aria-label="统计范围" data-usage-days '+(usageLoading?'disabled':'')+'><option value="7" '+(usageDays===7?'selected':'')+
      '>最近 7 天</option><option value="30" '+(usageDays===30?'selected':'')+'>最近 30 天</option></select></label>'+
      (usageLoading?'<p role="status">正在读取用量…</p>':usageError?'<p role="alert">'+esc(usageError)+'</p><button type="button" class="btn" data-usage-retry>重试</button>':
        modelUsage?modelUsageOverview(modelUsage):'')+'</section>';
  }

  async function loadUsage({render=true}={}){
    usageLoading=true;
    usageError='';
    if(render)paint();
    try{
      modelUsage=await api('/api/v2/settings/model-usage/overview?days='+usageDays,{signal:ctx.signal,timeout:12000});
    }catch(e){if(!ctx.signal?.aborted)usageError=e.message;}
    finally{usageLoading=false;if(render&&!ctx.signal?.aborted){paint();container.querySelector('[data-usage-days]')?.focus();}}
  }

  function backupHTML(){
    if(!backup)return '';
    const last=backup.result;
    return '<section class="settings-section"><div class="settings-head"><h2 class="settings-title">项目备份</h2></div>'+
      '<p class="settings-note">'+(backup.enabled?'每天自动保存在服务器的私有目录，保留 '+Number(backup.retentionDays)+' 天。':'自动备份未启用。')+'</p>'+
      '<p>'+esc(backup.running?'正在备份…':backup.error?'最近一次备份失败，稍后会自动重试。':last?
        '最近一次成功备份 '+fmtWhen(last.createdAt)+' · '+Number(last.files)+' 个文件':backup.enabled?'正在等待首次备份。':'')+'</p>'+
      (last&&backup.error?'<p>最近一次成功备份 '+esc(fmtWhen(last.createdAt))+'。</p>':'')+'</section>';
  }

  function syncResultHTML() {
    const result = sync && sync.lastResult;
    const parts = [];
    if (result && typeof result.total === 'number') {
      parts.push('已更新 ' + (Number(result.updated) || 0) + ' / ' + result.total);
      if (Number(result.failed) > 0) parts.push(result.failed + ' 个失败');
      if (Number(result.removed) > 0) parts.push('移除 ' + Number(result.removed) + ' 个已删除仓库');
    }
    if (result) {
      if (Number(result.imported) > 0) parts.push('自动导入 ' + Number(result.imported) + ' 个新仓库');
      if (Number(result.removedOther) > 0) parts.push('移除 ' + Number(result.removedOther) + ' 个非本人仓库');
    }
    if (!parts.length) parts.push(result ? '无变化' : '还没有同步记录');
    return '<p class="settings-sync-line">' +
      '<span>自动同步：每 1 分钟</span>' +
      '<span>上次：' + esc(fmtWhen(sync && (sync.lastRun || sync.startedAt)) || '尚未同步') + '</span>' +
      (sync && sync.running ? '<span class="settings-running">同步中…</span>' : '') +
    '</p>' +
    '<div class="settings-sync-result">' +
      '<span>' + esc(parts.join(' · ')) + '</span>' +
      '<button type="button" class="btn btn--text" data-action="sync-all"' +
        (syncing || (sync && sync.running) ? ' disabled' : '') + '>' +
        (syncing || (sync && sync.running) ? '同步中…' : '立即同步') + '</button>' +
    '</div>';
  }

  function paint() {
    if (!loaded) return;
    container.innerHTML = '<section class="settings-section">' +
      '<div class="settings-head"><h2 class="settings-title">GitHub</h2></div>' +
      '<p class="settings-note">只保存在这台机器。</p>' +
      (error ? errorLine(error) : '') +
      (github && github.connected
        ? '<div class="settings-connected"><p class="settings-login">@' + esc(github.login || 'connected') + '</p>' +
            '<a class="btn btn--text" href="#/github">管理导入 →</a>' +
            '<button type="button" class="btn btn--text" data-action="disconnect">断开</button></div>' +
            syncResultHTML()
        : '<form class="github-form" id="github-form" novalidate>' +
            '<label class="token-field"><span class="sr-only">GitHub token</span>' +
              '<input id="github-token" class="line-input token-input" type="password" autocomplete="off" spellcheck="false" placeholder="fine-grained token（repo 权限）">' +
            '</label>' +
            '<div class="pane-actions"><button type="submit" class="btn btn--primary" id="connect-btn">连接</button></div>' +
            '<div id="settings-error"></div>' +
          '</form>') +
    '</section>'+backupHTML()+usageHTML();
    container.querySelector('[data-usage-days]').onchange=e=>{usageDays=Number(e.target.value);void loadUsage();};
    container.querySelector('[data-usage-retry]')?.addEventListener('click',()=>void loadUsage());

    const form = container.querySelector('#github-form');
    if (form) {
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        const input = container.querySelector('#github-token');
        const button = container.querySelector('#connect-btn');
        const token = input.value.trim();
        const errBox = container.querySelector('#settings-error');
        if (!token) { errBox.innerHTML = errorLine('请填写 token。'); input.focus(); return; }
        button.disabled = true;
        button.textContent = '连接中…';
        try {
          await api('/api/v2/settings/github', { method: 'POST', body: { token } });
          await load();
        } catch (err) {
          errBox.innerHTML = errorLine(shortError(err.message));
          button.disabled = false;
          button.textContent = '连接';
        }
      });
    }
    const disconnect = container.querySelector('[data-action="disconnect"]');
    if (disconnect) {
      disconnect.addEventListener('click', async () => {
        disconnect.disabled = true;
        try {
          await api('/api/v2/settings/github', { method: 'DELETE' });
          github = { connected: false };
          sync = null;
          loaded = true;
          paint();
        } catch (err) {
          error = shortError(err.message);
          paint();
        }
      });
    }
    const syncAll = container.querySelector('[data-action="sync-all"]');
    if (syncAll) {
      syncAll.addEventListener('click', runSyncAll);
    }
  }

  async function runSyncAll() {
    if (syncing) return;
    syncing = true;
    error = null;
    paint();
    try {
      const res = await api('/api/v2/github/sync-all', { method: 'POST' });
      const jobId = res && res.job && res.job.id;
      if (!jobId) throw new Error('没有拿到同步任务');
      const job = await pollJob(jobId, { signal: ctx.signal });
      const result = job.result || {};
      const failed = Number(result.failed) || 0;
      showToast('已更新 ' + (Number(result.updated) || 0) + ' / ' + (Number(result.total) || 0),
        failed ? 'bad' : 'ok', failed ? failed + ' 个失败' : '');
    } catch (err) {
      error = shortError(err.message);
    } finally {
      syncing = false;
      await load();
    }
  }

  async function load() {
    try {
      const [res,backupState] = await Promise.all([
        api('/api/v2/github/status', { signal: ctx.signal }),
        api('/api/v2/settings/backup',{signal:ctx.signal,timeout:6000}).catch(()=>null),
        loadUsage({render:false}),
      ]);
      backup=backupState;
      github = (res && res.github) || { connected: false };
      sync = (res && res.sync) || null;
      error = null;
      loaded = true;
      paint();
    } catch (err) {
      if (ctx.signal && ctx.signal.aborted) return;
      github = { connected: false };
      sync = null;
      error = shortError(err.message);
      loaded = true;
      paint();
    }
  }
  await load();
  if (!loaded) container.innerHTML = emptyLine('设置加载失败。');
}
