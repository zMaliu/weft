// 路由：工作台（想法 + 项目）/ 想法详情 / 项目四步 / 设置 / GitHub 导入。
import { api, esc, showToast, skeleton } from './lib.js';

const main = document.getElementById('main');
const header = document.getElementById('site-header');
let controller = null;
let authState = { configured: false, authenticated: true, user: null };

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [pathPart, queryPart] = raw.split('?');
  const params = new URLSearchParams(queryPart || '');
  const segs = pathPart.split('/').filter(Boolean);
  if (segs[0] === 'p' && segs[1]) return { name: 'project', id: decodeURIComponent(segs[1]), params };
  if (segs[0] === 'ideas' && segs[1]) return { name: 'idea', id: decodeURIComponent(segs[1]), params };
  if (segs[0] === 'settings') return { name: 'settings', params };
  if (segs[0] === 'github') return { name: 'github', params };
  if (segs[0] === 'collaboration') return { name: 'collaboration', params };
  if (segs[0] === 'search') return { name: 'search', params };
  return { name: 'home', params };
}

function setHeader(html) {
  header.innerHTML = html;
  header.querySelector('[data-logout]')?.addEventListener('click', async e => {
    const button=e.currentTarget;
    button.disabled=true;
    try{
      await api('/api/v2/auth/logout', { method: 'POST' });
      location.assign(authState.portalLogout||'/');
    }catch(error){button.disabled=false;showToast(error.message,'bad');}
  });
}
function navigate(hash) { if (location.hash !== hash) location.hash = hash; }
function setTitle(text) { document.title = text ? text + ' · 织序 Weft' : '织序 Weft'; }

function brandHTML() {
  return '<a class="brand" href="#/" aria-label="织序 Weft 工作台">' +
    '<span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span>' +
    '<span class="brand-word">织序 <em>Weft</em></span>' +
  '</a>';
}

function workspaceHeader() {
  return '<div class="header-inner header-inner--workspace">' +
    brandHTML() +
    '<span class="header-spacer"></span>' +
    '<a class="header-link settings-link" href="#/search">搜索</a>' +
    (authState.user ? '<span class="header-user">@' + esc(authState.user.login) + '</span><button class="header-link" type="button" data-logout>退出</button>' : '') +
    (authState.workspaceAdmin ? '<a class="header-link settings-link" href="#/settings">设置</a>' : '') +
    '<button class="theme-toggle" data-theme-toggle aria-label="切换深色模式" title="切换深色模式"></button>' +
    '<a class="header-link mlserver-home" href="https://mlserver.us.ci/">MLserver ↗</a>' +
  '</div>';
}

function simpleHeader(backHref, title) {
  return '<div class="header-inner header-inner--project">' +
    '<a class="back-link" href="' + backHref + '">← 返回</a>' +
    '<span class="header-project">' + title + '</span>' +
    '<span class="header-spacer"></span>' +
    (authState.user ? '<span class="header-user">@' + esc(authState.user.login) + '</span><button class="header-link" type="button" data-logout>退出</button>' : '') +
    '<button class="theme-toggle" data-theme-toggle aria-label="切换深色模式" title="切换深色模式"></button>' +
    '<a class="header-link mlserver-home" href="https://mlserver.us.ci/">MLserver ↗</a>' +
  '</div>';
}

async function route() {
  controller?.abort();
  controller = new AbortController();
  const { signal } = controller;
  const current = (fn) => (...args) => { if (!signal.aborted) return fn(...args); };
  const view = document.createElement('div');
  view.innerHTML = '<div class="view-loading">' + skeleton(2) + '</div>';
  window.scrollTo(0, 0);
  main.className = 'main';
  main.replaceChildren(view);
  try {
    authState = await api('/api/v2/auth/status',{signal,timeout:12000,retryRead:true});
    if (signal.aborted) return;
    if (!authState.authenticated) {
      setHeader('<div class="header-inner">' + brandHTML() + '</div>');
      setTitle('登录');
      const loginError = new URLSearchParams(location.search).has('login_error');
      const next = encodeURIComponent(location.hash);
      view.innerHTML = '<section class="auth-panel"><h1>登录织序 Weft</h1>' +
        (loginError ? '<p class="inline-error" role="alert">登录未完成，请重试。</p>' : '') +
        (authState.portalLogin ? '<p>项目成员可用 GitHub 账号进入已授权的项目。管理员也可通过 MLserver 门户登录。</p>' : '') +
        (authState.configured ? '<a class="btn btn--primary" href="/api/v2/auth/github/start?next=' + next + '">使用 GitHub 登录</a>' : '') +
        (authState.portalLogin ? '<a class="btn" href="'+esc(authState.portalLogin)+'">使用 MLserver 门户</a>' : '') +
        (!authState.configured&&!authState.portalLogin ? '<p>GitHub 登录尚未配置，请联系管理员。</p>' : '') + '</section>';
      main.focus({ preventScroll: true });
      return;
    }
    const parsed = parseHash();
    if (parsed.name === 'home' && /^#?\/?(ideas|main)?$/.test(location.hash)) {
      history.replaceState(null, '', '#/');
    }
    const ctx = {
      ...parsed, signal, auth: authState,
      navigate: current(navigate), reload: current(route),
      setHeader: current(setHeader), setTitle: current(setTitle),
    };
    if (parsed.name === 'home') {
      main.classList.add('main--workspace');
      setHeader(workspaceHeader());
      setTitle('');
      const {mountMain}=await import('./main.js');
      if(!signal.aborted)await mountMain(view,ctx);
    } else if (parsed.name === 'idea') {
      main.classList.add('main--idea');
      setHeader(simpleHeader('#/', '想法'));
      setTitle('想法');
      if(ctx.params.get('view')==='details'||ctx.params.has('analyze')){
        const {mountIdea}=await import('./ideas.js');
        if(!signal.aborted)await mountIdea(view,ctx);
      }else{
        const {mountIdeaConversation}=await import('./idea-agent.js');
        if(!signal.aborted)await mountIdeaConversation(view,ctx);
      }
    } else if (parsed.name === 'settings') {
      main.classList.add('main--settings');
      setHeader(simpleHeader('#/', '设置'));
      setTitle('设置');
      const {mountSettings}=await import('./settings.js');
      if(!signal.aborted)await mountSettings(view,ctx);
    } else if (parsed.name === 'github') {
      main.classList.add('main--workspace');
      setHeader(workspaceHeader());
      setTitle('从 GitHub 导入');
      const {mountGithub}=await import('./github.js');
      if(!signal.aborted)await mountGithub(view,ctx);
    } else if(parsed.name==='collaboration'){
      main.classList.add('main--workspace');
      setHeader(simpleHeader('#/','协作总览'));
      setTitle('协作总览');
      const {mountCollaboration}=await import('./collaboration.js');
      if(!signal.aborted)await mountCollaboration(view,ctx);
    } else if(parsed.name==='search'){
      main.classList.add('main--workspace');
      setHeader(simpleHeader('#/','搜索'));
      setTitle('搜索');
      const {mountSearch}=await import('./search.js');
      if(!signal.aborted)await mountSearch(view,ctx);
    } else {
      main.classList.add('main--project');
      setHeader(simpleHeader('#/', ''));
      setTitle('');
      const {mount}=await import('./project.js');
      if(!signal.aborted)await mount(view,ctx);
    }
  } catch (err) {
    if (!signal.aborted) {
      setHeader(workspaceHeader());
      view.innerHTML = '<div class="pane"><p class="empty-line">页面加载失败。</p><p class="inline-error" role="alert">' +
        esc(err?.message || '未知错误') + '</p><button class="btn" type="button">重新加载</button></div>';
      view.querySelector('button').addEventListener('click',()=>location.reload());
    }
  }
  if (!signal.aborted && !view.contains(document.activeElement) && !header.contains(document.activeElement)) {
    main.focus({ preventScroll: true });
  }
}

document.querySelector('.skip-link').addEventListener('click', (event) => {
  event.preventDefault();
  main.focus();
});
window.addEventListener('hashchange', route);
route();
