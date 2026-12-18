// Project checkouts used by Weft's code view and isolated preview runner.
// The checkout is always rooted under WORKSPACE_DIR and Git credentials stay in process env.

import { execFile as execFileCallback } from 'node:child_process';
import { promisify } from 'node:util';
import { lstat, mkdir, mkdtemp, readdir, readFile, realpath, rm, stat, writeFile } from 'node:fs/promises';
import { dirname, extname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import {randomBytes} from 'node:crypto';
import { githubToken, githubError } from './github.mjs';

const execFile = promisify(execFileCallback);
const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '..', '..');
const WORKSPACE_DIR = resolve(process.env.LOOM_WORKSPACE_DIR || join(APP, 'data/v2/workspaces'));
const SAFE_ID = /^[a-z0-9][a-z0-9_-]{0,63}$/i;
const DEFAULT_TIMEOUT_MS = 30000;

function workspacePath(id) {
  if (!SAFE_ID.test(String(id || ''))) throw githubError(400, '项目 ID 无效');
  return join(WORKSPACE_DIR, id);
}

function gitEnv(token) {
  const env = { ...process.env, GIT_TERMINAL_PROMPT: '0', GCM_INTERACTIVE: 'never' };
  if (token) {
    const header = 'AUTHORIZATION: basic ' + Buffer.from('x-access-token:' + token).toString('base64');
    env.GIT_CONFIG_COUNT = '1';
    env.GIT_CONFIG_KEY_0 = 'http.https://github.com/.extraheader';
    env.GIT_CONFIG_VALUE_0 = header;
  }
  return env;
}

async function git(cwd, args, token, options = {}) {
  try {
    const result = await execFile('git', args, {
      cwd,
      env: gitEnv(token),
      timeout: options.timeout || DEFAULT_TIMEOUT_MS,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    });
    return String(result.stdout || '').trim();
  } catch (error) {
    const detail = String(error.stderr || error.message || 'Git 操作失败').trim();
    const safe = detail.replace(/https?:\/\/[^\s]+/g, (url) => url.replace(/:[^/@]+@/, ':***@'));
    throw githubError(502, 'Git 工作区操作失败：' + safe.slice(0, 500));
  }
}

async function isCheckout(path) {
  try {
    const info = await stat(join(path, '.git'));
    return info.isDirectory() || info.isFile();
  } catch {
    return false;
  }
}

export function workspaceDirectory(id) {
  return workspacePath(id);
}

export async function initializeEmptyRepository(repo, branch, {beforePush, readHead}) {
  if (!/^[\w-]+\/[\w.-]+$/.test(repo) || typeof branch !== 'string' || !branch || branch.length > 240) {
    throw githubError(422, '仓库或默认分支名称无效');
  }
  const token = await githubToken();
  if (!token) throw githubError(400, '需要 GitHub 集成 Token 才能初始化仓库');
  const path = await mkdtemp(join(tmpdir(), 'weft-github-init-'));
  try {
    const ref = 'refs/heads/' + branch;
    await git(path, ['check-ref-format', ref]);
    await git(path, ['init', '--template=', '--object-format=sha1']);
    await writeFile(join(path, 'README.md'), '# Project\n\nInitial commit created by Weft.\n');
    await git(path, ['-c', 'core.hooksPath=/dev/null', 'add', '-f', '--', 'README.md']);
    await git(path, ['-c', 'core.hooksPath=/dev/null', '-c', 'user.name=Weft', '-c', 'user.email=weft@users.noreply.github.com',
      'commit', '--no-gpg-sign', '-m', 'chore: initialize repository']);
    const sha = await git(path, ['rev-parse', 'HEAD']);
    await beforePush();
    // This commit has no parents. A normal push cannot replace a concurrently
    // created default branch, and Git checks the ref again when applying it.
    let pushFailed=false;
    try {
      await git(path, ['-c', 'core.hooksPath=/dev/null', 'push', '--no-verify', '--no-follow-tags', '--recurse-submodules=no',
        'https://github.com/' + repo + '.git', sha + ':' + ref], token);
    } catch {
      pushFailed=true;
    }
    if (await readHead().catch(() => null) !== sha) {
      throw githubError(409, pushFailed ? '未能确认空仓库初始化。请检查 GitHub 的当前分支和写入权限，再重试'
        : 'GitHub 默认分支已变化或暂未同步，请核对仓库后重试');
    }
    return sha;
  } finally {
    await rm(path, {recursive:true, force:true});
  }
}

export async function deleteWorkspace(id) {
  const target = workspacePath(id);
  const base = await realpath(WORKSPACE_DIR).catch(() => '');
  if (!base) return false;
  const actual = await realpath(target).catch(() => '');
  if (!actual) return false;
  if (!inside(base, actual) || actual === base) throw githubError(400, '拒绝删除工作区目录');
  await rm(actual, { recursive: true, force: true });
  return true;
}

export async function createWorkspaceBranchSnapshot(id, branch,{pr,repo}={}) {
  const path = workspacePath(id);
  const token = await githubToken();
  if (!token) throw githubError(400, '需要 GitHub 集成 Token 才能预览指定分支');
  const root = await realpath(WORKSPACE_DIR).catch(() => '');
  const checkout = await realpath(path).catch(() => '');
  if (!root || !checkout || !inside(root, checkout)) throw githubError(404, '项目工作区不存在');
  const name = String(branch || '').trim();
  if (!name || name.length > 240 || name.startsWith('-') || name.includes('..')) throw githubError(400, '分支名称无效');
  await git(checkout, ['check-ref-format', '--branch', name], token);
  const snapshot = join(tmpdir(), 'weft-preview-source-' + String(id).toLowerCase() + '-' + randomBytes(8).toString('hex'));
  let sha;
  if(repo||pr!==undefined){
    if(pr!==undefined&&(!Number.isSafeInteger(pr)||pr<1))throw githubError(400,'PR 编号无效');
    if(repo&&!/^[\w.-]+\/[\w.-]+$/.test(repo))throw githubError(400,'仓库名称无效');
    const ref='refs/weft/checks/'+randomBytes(12).toString('hex');
    const source=pr===undefined?'refs/heads/'+name:'refs/pull/'+pr+'/head';
    const remote=repo?'https://github.com/'+repo+'.git':'origin';
    try{
      await git(checkout,['fetch','--no-tags','--no-write-fetch-head',remote,source+':'+ref],token,{timeout:120000});
      sha=await git(checkout,['rev-parse','--verify',ref+'^{commit}'],token);
      await git(checkout,['worktree','add','--detach',snapshot,sha],token,{timeout:30000});
    }finally{
      await git(checkout,['update-ref','-d',ref],token).catch(()=>{});
    }
  }else{
    const ref='refs/remotes/origin/'+name;
    await git(checkout,['fetch','--no-tags','origin','+refs/heads/'+name+':'+ref],token,{timeout:120000});
    sha=await git(checkout,['rev-parse','--verify',ref+'^{commit}'],token);
    await git(checkout,['worktree','add','--detach',snapshot,sha],token,{timeout:30000});
  }
  return {
    path: snapshot, sha,
    cleanup: async () => {
      await git(checkout, ['worktree', 'remove', '--force', snapshot], token, { timeout: 30000 }).catch(() => {});
      await rm(snapshot, { recursive: true, force: true }).catch(() => {});
    },
  };
}

export async function readWorkspaceBranchContext(id, branch, { maxFiles = 18, maxChars = 28000 } = {}) {
  const snapshot = await createWorkspaceBranchSnapshot(id, branch);
  try {
    const allowedExtensions = new Set(['.js', '.mjs', '.cjs', '.jsx', '.ts', '.tsx', '.vue', '.svelte', '.html', '.css', '.scss', '.json', '.md', '.py', '.go', '.rs', '.java', '.php', '.sql', '.yaml', '.yml']);
    const ignoredNames = new Set(['package-lock.json', 'pnpm-lock.yaml', 'yarn.lock', 'bun.lockb']);
    const candidates = [];
    async function walk(directory, depth) {
      if (depth > 9 || candidates.length >= 900) return;
      const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
      for (const entry of entries) {
        if (entry.name === '.git' || entry.name === 'node_modules' || entry.name === 'dist' || entry.name === 'build' || entry.name === 'coverage' || entry.name === '.next' || entry.name === 'vendor' || isSensitivePath(entry.name)) continue;
        const absolute = join(directory, entry.name);
        if (entry.isSymbolicLink()) continue;
        if (entry.isDirectory()) await walk(absolute, depth + 1);
        else if (entry.isFile() && allowedExtensions.has(extname(entry.name).toLowerCase()) && !ignoredNames.has(entry.name.toLowerCase()) && !isSensitivePath(entry.name)) {
          candidates.push({ absolute, path: resolve(absolute).slice(snapshot.path.length + 1) });
        }
        if (candidates.length >= 900) break;
      }
    }
    await walk(snapshot.path, 0);
    candidates.sort((a, b) => {
      const priority = (file) => file.path === 'package.json' ? 0 : /(^|\/)(src|app|pages|components|routes)(\/|$)/i.test(file.path) ? 1 : /readme/i.test(file.path) ? 2 : 3;
      return priority(a) - priority(b) || a.path.localeCompare(b.path);
    });
    const files = [];
    let chars = 0;
    for (const candidate of candidates) {
      if (files.length >= maxFiles || chars >= maxChars) break;
      const info = await stat(candidate.absolute).catch(() => null);
      if (!info?.isFile() || info.size > 24000) continue;
      const content = await readFile(candidate.absolute, 'utf8').catch(() => '');
      if (!content || content.includes('\0') || /(?:gh[pousr]_[A-Za-z0-9]{20,}|sk-[A-Za-z0-9_-]{10,}|AKIA[0-9A-Z]{16})/.test(content)) continue;
      const clipped = content.slice(0, Math.max(0, maxChars - chars));
      if (!clipped) break;
      files.push({ path: candidate.path, content: clipped });
      chars += clipped.length;
    }
    return { files, sha:snapshot.sha, path:snapshot.path, cleanup: snapshot.cleanup };
  } catch (error) {
    await snapshot.cleanup();
    throw error;
  }
}

function inside(root, target) {
  return target === root || target.startsWith(root + '/');
}

export async function listWorkspaceFiles(id) {
  const root = await realpath(workspacePath(id)).catch(() => '');
  const base = await realpath(WORKSPACE_DIR).catch(() => '');
  if (!root || !base || !inside(base, root)) throw githubError(404, '项目工作区不存在');
  const ignored = new Set(['.git', 'node_modules', 'dist', 'build', 'coverage', '.next', '.nuxt', 'vendor']);
  const out = [];
  async function walk(directory, depth) {
    if (depth > 12 || out.length >= 600) return;
    const entries = await readdir(directory, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      if (ignored.has(entry.name) || entry.name.startsWith('.weft-') || isSensitivePath(entry.name)) continue;
      const absolute = join(directory, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) await walk(absolute, depth + 1);
      else if (entry.isFile()) out.push(resolve(absolute).slice(root.length + 1));
      if (out.length >= 600) break;
    }
  }
  await walk(root, 0);
  return { files: out.sort((a, b) => a.localeCompare(b)), truncated: out.length >= 600 };
}

export async function readWorkspaceFile(id, relativePath) {
  const root = await realpath(workspacePath(id)).catch(() => '');
  if (!root || !relativePath || String(relativePath).includes('\0')) throw githubError(400, '文件路径无效');
  // Reject sensitive names before resolving them. This keeps the response the
  // same whether a secret file exists, and avoids resolving platform-specific
  // aliases such as macOS /tmp -> /private/tmp for a path we must never serve.
  if (String(relativePath).split(/[\\/]/).some(isSensitivePath)) throw githubError(404, '文件不存在');
  const lexicalTarget = resolve(root, String(relativePath));
  if (!inside(root, lexicalTarget) || lexicalTarget === root) throw githubError(400, '文件路径超出项目工作区');
  const components = lexicalTarget.slice(root.length).split(/[\\/]/).filter(Boolean);
  let cursor = root;
  for (const component of components) {
    cursor = join(cursor, component);
    const componentInfo = await lstat(cursor).catch(() => null);
    if (!componentInfo || componentInfo.isSymbolicLink()) throw githubError(404, '文件不存在');
  }
  const target = await realpath(lexicalTarget).catch(() => '');
  if (!target || !inside(root, target)) throw githubError(400, '文件路径超出项目工作区');
  const info = await stat(target).catch(() => null);
  if (!info?.isFile()) throw githubError(404, '文件不存在');
  if (info.size > 300 * 1024) throw githubError(413, '文件过大，暂不支持在网页中查看');
  const content = await readFile(target);
  if (content.includes(0)) throw githubError(415, '二进制文件不能作为文本查看');
  return { path: target.slice(root.length + 1), content: content.toString('utf8') };
}

function isSensitivePath(name) {
  const value = String(name || '').toLowerCase();
  return ['.git','.ssh','.npmrc','.netrc','id_rsa','id_ed25519','.pypirc','.yarnrc.yml'].includes(value) || value.startsWith('.env') || /^secrets?\./i.test(value) || /(?:credential|secret|private.?key)/i.test(value) ||
    /\.(?:pem|key|p12|pfx)$/i.test(value);
}

export async function syncWorkspace(doc, { initialize = false } = {}) {
  if (!doc?.github?.fullName) throw githubError(400, '请先关联 GitHub 仓库');
  const id = doc.project?.id;
  const path = workspacePath(id);
  const token = await githubToken();
  if (!token) throw githubError(400, '需要连接 GitHub 集成账号后才能同步工作区');
  await mkdir(WORKSPACE_DIR, { recursive: true });

  if (!(await isCheckout(path))) {
    if (!initialize) return { enabled: false, status: 'not_initialized', path: '', branch: '', dirty: false, ahead: 0, behind: 0 };
    const full = await realpath(WORKSPACE_DIR);
    const target = join(full, id);
    if (!target.startsWith(full + '/') || target === full) throw githubError(400, '工作区路径不安全');
    await execFile('git', ['clone', '--origin', 'origin', '--', 'https://github.com/' + doc.github.fullName + '.git', target], {
      cwd: full,
      env: gitEnv(token),
      timeout: 120000,
      maxBuffer: 2 * 1024 * 1024,
      windowsHide: true,
    }).catch(async (error) => {
      const detail = String(error.stderr || error.message || '克隆失败').trim().slice(0, 500);
      await rm(target, { recursive: true, force: true }).catch(() => {});
      throw githubError(502, '无法创建 Git 工作区：' + detail);
    });
  }

  const root = await realpath(WORKSPACE_DIR);
  const checkout = await realpath(path).catch(() => '');
  if (!checkout || !checkout.startsWith(root + '/')) throw githubError(400, '工作区路径不在允许目录中');

  // Re-linked or renamed repositories keep the same project workspace. Update
  // origin before fetching so the next sync follows the repository now on the project.
  const origin = await git(checkout, ['remote', 'get-url', 'origin'], token);
  const expectedOrigin = 'https://github.com/' + doc.github.fullName + '.git';
  if (origin.replace(/\.git$/, '').toLowerCase() !== expectedOrigin.replace(/\.git$/, '').toLowerCase()) {
    await git(checkout, ['remote', 'set-url', 'origin', expectedOrigin], token);
  }

  await git(checkout, ['fetch', '--prune', 'origin'], token, { timeout: 120000 });
  const branch = await git(checkout, ['branch', '--show-current'], token);
  const defaultBranch = String(doc.github.defaultBranch || 'main');
  const dirtyText = await git(checkout, ['status', '--porcelain=v1', '--untracked-files=all'], token);
  const dirty = Boolean(dirtyText);
  const localSha = await git(checkout, ['rev-parse', 'HEAD'], token);
  const remoteRef = 'refs/remotes/origin/' + defaultBranch;
  const remoteSha = await git(checkout, ['rev-parse', '--verify', remoteRef], token).catch(() => '');
  let ahead = 0;
  let behind = 0;

  if (remoteSha) {
    const counts = await git(checkout, ['rev-list', '--left-right', '--count', 'HEAD...' + remoteRef], token);
    [ahead, behind] = counts.split(/\s+/).map((value) => Number(value) || 0);
    if (!dirty && branch === defaultBranch && ahead === 0 && behind > 0) {
      await git(checkout, ['merge', '--ff-only', remoteRef], token);
      const updatedSha = await git(checkout, ['rev-parse', 'HEAD'], token);
      return {
        enabled: true,
        status: 'synced',
        path: checkout,
        branch,
        dirty: false,
        ahead: 0,
        behind: 0,
        localSha: updatedSha,
        remoteSha,
        syncedAt: new Date().toISOString(),
        message: '已快进到 GitHub 最新提交',
      };
    }
  }

  const status = dirty ? 'local_changes' : ahead && behind ? 'diverged' : ahead ? 'ahead' : behind ? 'behind' : 'synced';
  const message = dirty ? '工作区有未提交修改，已抓取远端但保留本地文件'
    : status === 'diverged' ? '本地与 GitHub 已分叉，需要人工处理'
      : status === 'ahead' ? '本地分支领先 GitHub，未自动覆盖'
        : status === 'behind' ? '本地分支落后 GitHub，当前分支不是默认分支，未自动切换'
          : '工作区已是最新';
  return {
    enabled: true,
    status,
    path: checkout,
    branch,
    dirty,
    ahead,
    behind,
    localSha,
    remoteSha: remoteSha || null,
    syncedAt: new Date().toISOString(),
    message,
  };
}
