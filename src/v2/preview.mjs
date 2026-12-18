// Run project previews from a disposable copy inside a resource-limited Docker container.
import { execFile as execFileCallback } from 'node:child_process';
import { randomBytes, timingSafeEqual } from 'node:crypto';
import { promisify } from 'node:util';
import { cp, lstat, mkdtemp, readFile, realpath, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { createWorkspaceBranchSnapshot, workspaceDirectory } from './workspace.mjs';
import { githubError } from './github.mjs';
import { redactCheckOutput } from './check-evidence.mjs';

const execFile = promisify(execFileCallback);
const previews = new Map();
const previewStarts = new Map();
const previewStops = new Map();
const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const IMAGE = process.env.LOOM_PREVIEW_IMAGE || 'node:22-alpine';
const IGNORED = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.next', '.nuxt', 'vendor', '.weft-preview']);
const TOKEN_TTL_MS = Math.min(12 * 60 * 60 * 1000, Math.max(60_000, Number(process.env.LOOM_PREVIEW_TOKEN_TTL_MS) || 12 * 60 * 60 * 1000));
export const PREVIEW_TIMEOUT_MS = Math.max(120_000, Number(process.env.LOOM_PREVIEW_TIMEOUT_MS) || 120_000);
const FRAME_ORIGIN = (() => { try { return new URL(process.env.LOOM_PUBLIC_URL || 'http://127.0.0.1:3410').origin; } catch { return "'self'"; } })();

function containerName(id) {
  if (!SAFE_ID.test(String(id || ''))) throw githubError(400, '项目 ID 无效');
  return 'weft-preview-' + id.toLowerCase();
}

function networkName(id) {
  containerName(id);
  return 'weft-preview-net-' + id.toLowerCase();
}

const proxyName = name => name + '-proxy';
const loopbackRelay = `const http=require('node:http');
const target=process.argv[1];
http.createServer((request,response)=>{
  const relay=http.request({hostname:target,port:3000,path:request.url,method:request.method,headers:request.headers}, upstream=>{
    response.writeHead(upstream.statusCode,upstream.headers);
    upstream.pipe(response);
  });
  relay.setTimeout(120000,()=>relay.destroy());
  relay.on('error',()=>{if(!response.headersSent)response.writeHead(502);response.end();});
  response.on('close',()=>relay.destroy());
  request.pipe(relay);
}).listen(3000,'0.0.0.0');`;

async function docker(args, options = {}) {
  try {
    const executable = String(process.env.LOOM_DOCKER_BIN || 'docker').trim() || 'docker';
    const result = await execFile(executable, args, {
      timeout: options.timeout || 30000,
      maxBuffer: 1024 * 1024,
      windowsHide: true,
    });
    return String(result.stdout || '').trim();
  } catch (error) {
    const detail = redactCheckOutput(error.stderr || error.message || 'Docker 预览操作失败').trim();
    throw githubError(503, '隔离预览失败：' + detail.slice(0, 600));
  }
}

async function snapshotWorkspace(id, sourcePath = workspaceDirectory(id)) {
  const source = await realpath(sourcePath).catch(() => '');
  if (!source) throw githubError(404, '请先启用项目工作区');
  const destination = await mkdtemp(join(tmpdir(), 'weft-preview-' + id.toLowerCase() + '-'));
  let bytes = 0;
  let files = 0;
  await cp(source, destination, {
    recursive: true,
    dereference: false,
    filter: async (path) => {
      if (path === source) return true;
      const relative = path.slice(source.length + 1);
      if (relative.split(/[\\/]/).some((part) => IGNORED.has(part) || part.startsWith('.weft-')) || isSensitivePath(relative)) return false;
      const info = await lstat(path).catch(() => null);
      if (!info || info.isSymbolicLink()) return false;
      if (info.isDirectory()) return true;
      if (!info.isFile()) return false;
      files += 1;
      bytes += info.size;
      if (files > 12000 || bytes > 200 * 1024 * 1024) throw githubError(413, '项目文件过多，无法创建预览副本');
      return true;
    },
  }).catch(async (error) => {
    await rm(destination, { recursive: true, force: true });
    throw error;
  });
  await execFile('chmod', ['-R', 'a+rwX', destination], { timeout: 15000 }).catch(async () => {
    await rm(destination, { recursive: true, force: true });
    throw githubError(503, '无法准备隔离预览目录');
  });
  const packageJson = await readFile(join(destination, 'package.json'), 'utf8').catch(() => '');
  if (!packageJson) {
    await rm(destination, { recursive: true, force: true });
    throw githubError(422, '当前预览支持包含 package.json 的 Node.js 项目');
  }
  let pkg;
  try { pkg = JSON.parse(packageJson); } catch {
    await rm(destination, { recursive: true, force: true });
    throw githubError(422, 'package.json 格式无效');
  }
  const scripts = pkg.scripts && typeof pkg.scripts === 'object' ? pkg.scripts : {};
  const script = typeof scripts.dev === 'string' ? 'dev' : typeof scripts.start === 'string' ? 'start' : '';
  if (!script) {
    await rm(destination, { recursive: true, force: true });
    throw githubError(422, 'package.json 需要配置 dev 或 start 脚本');
  }
  const dependencies = { ...(pkg.dependencies || {}), ...(pkg.devDependencies || {}) };
  const framework = dependencies.vite || /\bvite\b/.test(String(scripts[script])) ? 'vite'
    : dependencies.next || /\bnext\b/.test(String(scripts[script])) ? 'next' : 'generic';
  return { destination, script, framework };
}

export function startWorkspacePreview(id, branch = '', options = {}) {
  const name=containerName(id);
  if(previewStarts.has(name)||previewStops.has(name))throw githubError(409,'预览正在切换状态，请稍后刷新');
  const starting=launchPreview(id,branch,options).finally(()=>previewStarts.delete(name));
  previewStarts.set(name,starting);
  return starting;
}

async function launchPreview(id, branch, {pr,repo,commit,replace,authorize}={}) {
  const name = containerName(id);
  const network = networkName(id);
  const existing=previews.get(name);
  if(existing&&!replace){
    if(existing.branch===branch&&existing.pr===pr&&(!commit||commit===existing.commit))return getWorkspacePreview(id);
    throw githubError(409,'已有其他版本正在运行，请选择切换并运行');
  }
  let branchSnapshot = null;
  if (branch) branchSnapshot = await createWorkspaceBranchSnapshot(id, branch,{pr,repo});
  let snapshot;
  try {
    if(commit&&branchSnapshot?.sha!==commit)throw githubError(409,'预览提交已变化，请刷新后重试');
    snapshot = await snapshotWorkspace(id, branchSnapshot?.path || workspaceDirectory(id));
  } finally {
    await branchSnapshot?.cleanup();
  }
  const { destination, script, framework } = snapshot;
  const token = randomBytes(32).toString('base64url');
  const previewBase = '/p/' + encodeURIComponent(id.toLowerCase()) + '/' + token + '/';
  let replacing=false;
  try {
    await authorize?.();
    replacing=true;
    await removePreview(id);
    await docker(['run', '--rm', '--memory', '512m', '--cpus', '1', '--pids-limit', '128',
      '--security-opt', 'no-new-privileges', '--cap-drop', 'ALL', '--user', 'node',
      '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
      '--mount', 'type=bind,src=' + destination + ',dst=/workspace', '--workdir', '/workspace',
      '--add-host', 'host.docker.internal:127.0.0.1', IMAGE, 'npm', 'install', '--ignore-scripts', '--no-audit', '--no-fund'], { timeout: 180000 });
    await docker(['network', 'rm', network]).catch(() => {});
    await docker(['network', 'create', '--internal', network]);
    const previewArgs = framework === 'vite' ? ' --host 0.0.0.0 --port 3000 --base ' + previewBase
      : framework === 'next' ? ' --hostname 0.0.0.0 --port 3000' : ' --host 0.0.0.0 --port 3000';
    await docker(['run', '--detach', '--rm', '--name', name,
      '--network', network,
      '--memory', '512m', '--cpus', '1', '--pids-limit', '128',
      '--security-opt', 'no-new-privileges', '--cap-drop', 'ALL', '--user', 'node',
      '--tmpfs', '/tmp:rw,noexec,nosuid,size=64m',
      '--workdir', '/workspace', '--env', 'PORT=3000', '--env', 'HOST=0.0.0.0', '--env', 'HOSTNAME=0.0.0.0',
      '--mount', 'type=bind,src=' + destination + ',dst=/workspace',
      IMAGE, 'sh', '-lc', 'exec npm run ' + script + ' --' + previewArgs], { timeout: 120000 });
    // The code container stays on an internal network. Docker Desktop cannot
    // publish its ports directly, so only a fixed-purpose relay also uses bridge.
    await docker(['run','--detach','--rm','--name',proxyName(name),'--network','bridge','--publish','127.0.0.1::3000',
      '--memory','128m','--cpus','0.5','--pids-limit','48','--security-opt','no-new-privileges',
      '--cap-drop','ALL','--user','node','--read-only',IMAGE,'node','-e',loopbackRelay,name]);
    await docker(['network','connect',network,proxyName(name)]);
    const published = await docker(['port', proxyName(name), '3000/tcp']);
    const port = Number((published.match(/:(\d+)\s*$/m) || [])[1]);
    if (!Number.isInteger(port)) throw githubError(503, 'Docker 未分配预览端口');
    const preview = { id, name, port, destination, script, previewBase, token, branch: branch || '', pr, repo,
      commit:branchSnapshot?.sha||'',startedAt: new Date().toISOString(), expiresAt: Date.now() + TOKEN_TTL_MS };
    const deadline = Date.now() + 60000;
    let lastError;
    while (Date.now() < deadline) {
      const running = await docker(['inspect', '--format', '{{.State.Running}}', name]).catch(() => 'false');
      if (running !== 'true') break;
      let ready=false;
      try {
        const response = await fetch('http://127.0.0.1:' + port + previewBase, { signal: AbortSignal.timeout(1500) });
        await response.body?.cancel();
        ready=response.status<400;
      } catch (error) { lastError = error; }
      if(ready){
        await authorize?.();
        previews.set(name,preview);
        return describePreview(preview);
      }
      await new Promise((resolveWait) => setTimeout(resolveWait, 800));
    }
    throw githubError(503, '预览服务未能启动，请确认启动脚本监听 PORT 和 HOST' + (lastError ? '，等待页面响应超时' : ''));
  } catch (error) {
    if(replacing)await removePreview(id);
    await rm(destination, { recursive: true, force: true }).catch(() => {});
    throw error;
  }
}

const describePreview=preview=>({running:true,url:preview.previewBase,script:preview.script,branch:preview.branch,
  pr:preview.pr,commit:preview.commit,startedAt:preview.startedAt});

export async function getWorkspacePreview(id,{repo}={}) {
  const name = containerName(id);
  const preview = previews.get(name);
  if (!preview) return { running: false, url: '' };
  if(repo!==undefined&&preview.repo!==repo)return {running:false,url:''};
  if (preview.expiresAt <= Date.now()) {
    if(!previewStarts.has(name))await stopWorkspacePreview(id);
    return { running: false, url: '' };
  }
  const running = await docker(['inspect', '--format', '{{.State.Running}}', name]).then((value) => value === 'true').catch(() => false);
  if (!running) {
    if(previewStarts.has(name)||previews.get(name)!==preview)return {running:false,url:''};
    await stopWorkspacePreview(id);
    return { running: false, url: '' };
  }
  if(previews.get(name)!==preview)return {running:false,url:''};
  return describePreview(preview);
}

export function stopWorkspacePreview(id) {
  // Archive and delete must also stop a preview that is still starting.
  const name=containerName(id);
  if(!previewStarts.has(name)&&!previews.has(name)&&!previewStops.has(name))return Promise.resolve({running:false,url:''});
  if(previewStops.has(name))return previewStops.get(name);
  const stopping=Promise.resolve(previewStarts.get(name)).catch(()=>{}).then(()=>removePreview(id))
    .finally(()=>previewStops.delete(name));
  previewStops.set(name,stopping);
  return stopping;
}

async function removePreview(id) {
  const name = containerName(id);
  const network = networkName(id);
  const preview = previews.get(name);
  previews.delete(name);
  await docker(['rm', '--force', proxyName(name)]).catch(() => {});
  await docker(['rm', '--force', name]).catch(() => {});
  await docker(['network', 'rm', network]).catch(() => {});
  if (preview) await rm(preview.destination, { recursive: true, force: true }).catch(() => {});
  await rm(join(tmpdir(), 'weft-preview-' + String(id).toLowerCase()), { recursive: true, force: true }).catch(() => {});
  return { running: false, url: '' };
}

export async function proxyWorkspacePreview(id, token, request, response, pathAndQuery = '/') {
  if (!['GET', 'HEAD', 'OPTIONS'].includes(request.method)) throw githubError(405, '预览只允许读取请求');
  const name = containerName(id);
  const preview = previews.get(name);
  if (!preview) throw githubError(404, '预览当前未运行');
  if (preview.expiresAt <= Date.now()) {
    if(!previewStarts.has(name))await stopWorkspacePreview(id);
    throw githubError(404, '预览链接已过期');
  }
  const received = Buffer.from(String(token || ''));
  const expected = Buffer.from(preview.token);
  if (received.length !== expected.length || !timingSafeEqual(received, expected)) throw githubError(403, '预览链接已失效');
  const running = await docker(['inspect', '--format', '{{.State.Running}}', name]).then((value) => value === 'true').catch(() => false);
  if (!running||previews.get(name)!==preview) throw githubError(503, '预览已停止，请刷新运行状态');
  if (request.method === 'OPTIONS') {
    response.writeHead(204, { 'Allow': 'GET, HEAD, OPTIONS', 'Cache-Control': 'no-store', 'Content-Security-Policy': 'frame-ancestors ' + FRAME_ORIGIN });
    return response.end();
  }
  const headers = previewRequestHeaders(request.headers);
  const upstream = await fetch('http://127.0.0.1:' + preview.port + pathAndQuery, {
    method: request.method,
    headers,
    redirect: 'manual',
    signal: AbortSignal.timeout(PREVIEW_TIMEOUT_MS),
  });
  const outputHeaders = previewResponseHeaders(upstream.headers);
  if (upstream.status >= 300 && upstream.status < 400 && upstream.headers.has('location')) {
    response.writeHead(502, {'Cache-Control':'no-store'});
    return response.end('预览暂不支持重定向');
  }
  if (outputHeaders['content-security-policy']) {
    outputHeaders['content-security-policy'] = outputHeaders['content-security-policy'].replace(/frame-ancestors\s+[^;]+;?/ig, '');
  }
  outputHeaders['Content-Security-Policy'] = [outputHeaders['content-security-policy'], 'frame-ancestors ' + FRAME_ORIGIN, 'sandbox allow-scripts', "base-uri 'none'", "form-action 'none'"].filter(Boolean).join('; ');
  outputHeaders['Allow'] = 'GET, HEAD, OPTIONS';
  outputHeaders['Referrer-Policy'] = 'no-referrer';
  outputHeaders['Cache-Control'] = 'no-store';
  response.writeHead(upstream.status, outputHeaders);
  if (!upstream.body || request.method === 'HEAD') return response.end();
  for await (const chunk of upstream.body) {
    if (!response.write(chunk)) await new Promise((resolveDrain) => response.once('drain', resolveDrain));
  }
  response.end();
}

function isSensitivePath(relative) {
  return String(relative || '').split(/[\\/]/).some((name) =>
    ['.npmrc','.netrc','.ssh','.yarnrc.yml','.pypirc','id_rsa','id_ed25519'].includes(name.toLowerCase()) ||
    name.toLowerCase().startsWith('.env') || /^secrets?\./i.test(name) || /(?:credential|secret|private.?key)/i.test(name) ||
    /\.(?:pem|key|p12|pfx)$/i.test(name));
}

export function previewRequestHeaders(source) {
  const allowed = new Set(['accept', 'accept-language', 'if-none-match', 'if-modified-since', 'range', 'user-agent']);
  const headers = new Headers();
  for (const [key, value] of Object.entries(source || {})) {
    const lower = key.toLowerCase();
    if (!allowed.has(lower) || value === undefined) continue;
    headers.set(lower, Array.isArray(value) ? value.join(', ') : String(value));
  }
  return headers;
}

export function previewResponseHeaders(source) {
  const removed = new Set(['connection', 'keep-alive', 'transfer-encoding', 'content-encoding', 'content-length', 'set-cookie', 'set-cookie2', 'strict-transport-security', 'x-frame-options', 'proxy-authenticate', 'proxy-authorization', 'te', 'trailer', 'upgrade', 'clear-site-data', 'refresh', 'location', 'link', 'reporting-endpoints', 'report-to', 'nel', 'alt-svc']);
  const output = {};
  source.forEach((value, key) => { if (!removed.has(key.toLowerCase())) output[key] = value; });
  return output;
}

export function isSensitivePreviewPath(relative) {
  return isSensitivePath(relative);
}
