// v5 路由：想法验证 / 主工作区 / 想法详情 / 设置 / 项目四步。
import { mountIdeas, mountIdea } from './ideas.js';
import { mountMain } from './main.js';
import { mountSettings } from './settings.js';
import { mountGithub } from './github.js';
import { mount as mountProject } from './project.js';
import { skeleton } from './lib.js';

const main = document.getElementById('main');
const header = document.getElementById('site-header');
let controller = null;
let routing = false;

function parseHash() {
  const raw = location.hash.replace(/^#/, '') || '/';
  const [pathPart, queryPart] = raw.split('?');
  const params = new URLSearchParams(queryPart || '');
  const segs = pathPart.split('/').filter(Boolean);
  if (segs[0] === 'p' && segs[1]) return { name: 'project', id: decodeURIComponent(segs[1]), params };
  if (segs[0] === 'ideas' && segs[1]) return { name: 'idea', id: decodeURIComponent(segs[1]), params };
  if (segs[0] === 'ideas') return { name: 'ideas', params };
  if (segs[0] === 'main') return { name: 'main', params };
  if (segs[0] === 'settings') return { name: 'settings', params };
  if (segs[0] === 'github') return { name: 'github', params };
  return { name: 'ideas', params };
}

function setHeader(html) { header.innerHTML = html; }
function navigate(hash) { if (location.hash !== hash) location.hash = hash; }
function setTitle(text) { document.title = text ? text + ' · 织序 Weft' : '织序 Weft'; }

function workspaceHeader(active, withSettings) {
  return '<div class="header-inner header-inner--workspace">' +
    '<a class="brand" href="#/ideas" aria-label="织序 Weft 首页">' +
      '<span class="brand-mark" aria-hidden="true"><i></i><i></i><i></i></span>' +
      '<span class="brand-word">织序 <em>Weft</em></span>' +
    '</a>' +
    '<nav class="workspace-tabs" aria-label="工作区">' +
      '<a class="workspace-tab' + (active === 'ideas' ? ' is-active' : '') + '" href="#/ideas"' +
        (active === 'ideas' ? ' aria-current="page"' : '') + '>想法验证</a>' +
      '<a class="workspace-tab' + (active === 'main' ? ' is-active' : '') + '" href="#/main"' +
        (active === 'main' ? ' aria-current="page"' : '') + '>主工作区</a>' +
    '</nav>' +
    '<span class="header-spacer"></span>' +
    (withSettings ? '<a class="header-link settings-link" href="#/settings">设置</a>' : '') +
    '<button class="theme-toggle" data-theme-toggle aria-label="切换深色模式" title="切换深色模式"></button>' +
    '<a class="header-link mlserver-home" href="/">Home</a>' +
  '</div>';
}

function simpleHeader(backHref, title) {
  return '<div class="header-inner header-inner--project">' +
    '<a class="back-link" href="' + backHref + '">← 返回</a>' +
    '<span class="header-project">' + title + '</span>' +
    '<span class="header-spacer"></span>' +
    '<button class="theme-toggle" data-theme-toggle aria-label="切换深色模式" title="切换深色模式"></button>' +
    '<a class="header-link mlserver-home" href="/">Home</a>' +
  '</div>';
}

const viewCtx = (extra) => Object.assign({
  signal: null,
  navigate,
  reload: route,
  setHeader,
  setTitle,
}, extra);

async function route() {
  if (routing) return;
  routing = true;
  if (controller) controller.abort();
  controller = new AbortController();
  const parsed = parseHash();
  if (parsed.name === 'ideas' && (!location.hash || location.hash === '#' || location.hash === '#/')) {
    try { history.replaceState(null, '', '#/ideas'); } catch { /* ignore */ }
  }
  window.scrollTo(0, 0);
  main.className = 'main';
  main.innerHTML = '<div class="view-loading">' + skeleton(2) + '</div>';
  try {
    if (parsed.name === 'ideas' || parsed.name === 'idea' || parsed.name === 'main') {
      main.classList.add('main--workspace');
      setHeader(workspaceHeader(parsed.name === 'main' ? 'main' : 'ideas', parsed.name === 'main'));
      setTitle(parsed.name === 'main' ? '主工作区' : '想法验证');
      if (parsed.name === 'ideas') {
        await mountIdeas(main, viewCtx({ signal: controller.signal }));
      } else if (parsed.name === 'idea') {
        await mountIdea(main, viewCtx({ id: parsed.id, signal: controller.signal }));
      } else {
        await mountMain(main, viewCtx({ signal: controller.signal }));
      }
    } else if (parsed.name === 'settings') {
      main.classList.add('main--settings');
      setHeader(simpleHeader('#/main', '设置'));
      setTitle('设置');
      await mountSettings(main, viewCtx({ signal: controller.signal }));
    } else if (parsed.name === 'github') {
      main.classList.add('main--workspace');
      setHeader(workspaceHeader('github', true));
      setTitle('从 GitHub 导入');
      await mountGithub(main, viewCtx({ signal: controller.signal }));
    } else {
      main.classList.add('main--project');
      setHeader(simpleHeader('#/main', ''));
      setTitle('');
      await mountProject(main, viewCtx({
        id: parsed.id,
        params: parsed.params,
        signal: controller.signal,
      }));
    }
  } catch (err) {
    if (!controller.signal.aborted) {
      setHeader(parsed.name === 'project' ? simpleHeader('#/main', '') : workspaceHeader('ideas', false));
      main.innerHTML = '<div class="pane"><p class="empty-line">页面加载失败。</p><p class="inline-error">' +
        (err && err.message ? err.message : '未知错误') + '</p></div>';
    }
  }
  main.focus({ preventScroll: true });
  routing = false;
}

window.addEventListener('hashchange', route);
route();
