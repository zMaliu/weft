// GitHub 授权与仓库活动：token 只存在本机 data/v2/settings.json（0600）或环境变量。
// 用 GITHUB_API_BASE 可把请求指向测试桩。

import { readFile, writeFile, mkdir, chmod, rename, unlink } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = dirname(fileURLToPath(import.meta.url));
const APP = join(HERE, '..', '..');
export const SETTINGS_PATH = process.env.LOOM_V2_SETTINGS || join(APP, 'data/v2/settings.json');
export const GITHUB_API_BASE = (process.env.GITHUB_API_BASE || 'https://api.github.com').replace(/\/+$/, '');

const nowIso = () => new Date().toISOString();
const str = (x) => (typeof x === 'string' ? x.trim() : '');
let settingsWriteQueue = Promise.resolve();

export function githubError(status, message, detail) {
  const err = new Error(message);
  err.status = status;
  if (detail) err.detail = detail;
  return err;
}

async function readSettingsRaw() {
  try {
    return JSON.parse(await readFile(SETTINGS_PATH, 'utf8'));
  } catch (err) {
    if (err.code === 'ENOENT') return {};
    throw err;
  }
}

async function writeSettingsDirect(settings) {
  await mkdir(dirname(SETTINGS_PATH), { recursive: true });
  const temp = SETTINGS_PATH + '.tmp-' + process.pid + '-' + randomBytes(6).toString('hex');
  try {
    await writeFile(temp, JSON.stringify(settings, null, 2) + '\n', { encoding: 'utf8', mode: 0o600 });
    await chmod(temp, 0o600).catch(() => {});
    await rename(temp, SETTINGS_PATH);
    await chmod(SETTINGS_PATH, 0o600).catch(() => {});
  } catch (error) {
    await unlink(temp).catch(() => {});
    throw error;
  }
}

async function updateSettingsRaw(update) {
  const previous = settingsWriteQueue;
  const pending = previous.catch(() => {}).then(async () => {
    const settings = await readSettingsRaw();
    const result = await update(settings);
    await writeSettingsDirect(settings);
    return result;
  });
  settingsWriteQueue = pending;
  return pending;
}

export function publicBaseUrl() {
  return (process.env.LOOM_PUBLIC_URL || 'https://loom.mlserver.us.ci').replace(/\/+$/, '');
}

export async function webhookSecret() {
  return updateSettingsRaw((settings) => {
    if (settings.github?.webhookSecret) return settings.github.webhookSecret;
    const secret = randomBytes(24).toString('hex');
    settings.github = settings.github || {};
    settings.github.webhookSecret = secret;
    return secret;
  });
}

export async function githubToken() {
  const settings = await readSettingsRaw();
  return str(settings.github && settings.github.token) || str(process.env.GITHUB_TOKEN);
}

export async function githubStatus() {
  const settings = await readSettingsRaw();
  const env = Boolean(process.env.GITHUB_TOKEN);
  const token = await githubToken();
  return {
    connected: Boolean(token),
    login: str(settings.github && settings.github.login) || null,
    defaultOwner: str(settings.github && settings.github.defaultOwner) || null,
    source: token ? (env && !settings.github?.token ? 'env' : 'file') : null,
  };
}

export async function saveGithubToken(token) {
  const value = str(token);
  if (!value) throw githubError(400, '请填写 GitHub token');
  const viewer = await verifyToken(value);
  await updateSettingsRaw((settings) => {
    settings.github = { ...(settings.github || {}), token: value, login: viewer.login, defaultOwner: viewer.login, updatedAt: nowIso() };
  });
  return { connected: true, login: viewer.login, defaultOwner: viewer.login };
}

export async function clearGithubToken() {
  await updateSettingsRaw((settings) => {
    if (settings.github) {
      delete settings.github.token;
      delete settings.github.login;
      delete settings.github.defaultOwner;
      delete settings.github.updatedAt;
      if (!settings.github.webhookSecret) delete settings.github;
    }
  });
  return { connected: false };
}

export async function deleteRepo(fullName) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  await ghFetch('/repos/' + fullName, { token, method: 'DELETE' });
  return { deleted: true, fullName };
}

async function ghFetch(path, { token, method = 'GET', body, page = false } = {}) {
  const auth = token || (await githubToken());
  if (!auth) throw githubError(400, '还没有连接 GitHub');
  const res = await fetch(GITHUB_API_BASE + path, {
    method,
    headers: {
      Authorization: 'Bearer ' + auth,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'weft-workbench',
      'Content-Type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data = null;
  try { data = text ? JSON.parse(text) : null; } catch { /* ignore */ }
  if (!res.ok) {
    const message = (data && data.message) || ('GitHub HTTP ' + res.status);
    const error=githubError(res.status === 401 || res.status === 403 ? 401 : (res.status === 404 ? 404 : 400), message, data);
    error.upstreamStatus=res.status;
    throw error;
  }
  return page ? {data, hasNext:/;\s*rel="next"/.test(res.headers.get('link')||'')} : data;
}

export async function verifyToken(token) {
  const me = await ghFetch('/user', { token });
  return { login: me.login, id: me.id };
}

export async function listBranches(fullName) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const list = await ghFetch('/repos/' + fullName + '/branches?per_page=100', { token });
  return (Array.isArray(list) ? list : []).map((b) => ({
    name: b.name,
    sha: (b.commit && b.commit.sha) || '',
  }));
}

export async function getCommit(fullName, sha) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const commit = await ghFetch('/repos/' + fullName + '/commits/' + sha, { token });
  return {
    sha: String(sha || '').slice(0, 7),
    message: String((commit.commit && commit.commit.message) || '').split('\n')[0],
    author: String((commit.commit && commit.commit.author && commit.commit.author.name) || (commit.author && commit.author.login) || ''),
    date: String((commit.commit && commit.commit.author && commit.commit.author.date) || ''),
    url: commit.html_url || '',
  };
}

export async function syncBranches(fullName, previous = []) {
  const prev = new Map((Array.isArray(previous) ? previous : []).map((b) => [b.name, b]));
  const list = await listBranches(fullName);
  let budget = 20;
  const out = [];
  for (const branch of list) {
    const old = prev.get(branch.name);
    let item = old && old.sha === branch.sha.slice(0, 7) && old.date
      ? { ...old }
      : { name: branch.name, sha: branch.sha.slice(0, 7), message: '', author: '', date: '', url: '' };
    if ((!old || old.sha !== branch.sha.slice(0, 7) || !old.date) && budget > 0) {
      budget -= 1;
      try {
        const detail = await getCommit(fullName, branch.sha);
        item = { name: branch.name, ...detail };
      } catch {
        /* 单个分支失败不阻塞 */
      }
    }
    out.push(item);
  }
  out.sort((a, b) => String(b.date || '').localeCompare(String(a.date || '')));
  return out.slice(0, 20);
}

export async function listIssues(fullName) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const list = await ghFetch('/repos/' + fullName + '/issues?state=all&per_page=50&sort=updated', { token });
  return (Array.isArray(list) ? list : [])
    .filter((x) => !x.pull_request)
    .map((x) => ({
      number: x.number,
      title: String(x.title || ''),
      state: x.state === 'closed' ? 'closed' : 'open',
      url: x.html_url || '',
      user: String((x.user && x.user.login) || ''),
      updatedAt: x.updated_at || null,
    }));
}

const issuePath=fullName=>{
  if(!/^[a-z0-9_-]+\/[a-z0-9_.-]+$/i.test(fullName)||['.','..'].includes(fullName.split('/')[1])){
    throw githubError(422,'GitHub 仓库名无效');
  }
  return '/repos/'+fullName+'/issues';
};

export async function listOpenIssuePage(fullName,page) {
  const {data,hasNext}=await ghFetch(issuePath(fullName)+'?state=open&sort=updated&per_page=30&page='+page,{page:true});
  return {issues:(Array.isArray(data)?data:[]).filter(issue=>!issue?.pull_request&&issue?.state==='open'&&
    Number.isSafeInteger(issue.number)&&issue.number>0&&typeof issue.title==='string'),hasNext};
}

export async function getIssueByNumber(fullName,number) {
  if(!Number.isSafeInteger(number)||number<1)throw githubError(422,'Issue 编号无效');
  const issue=await ghFetch(issuePath(fullName)+'/'+number);
  return issue?.number===number&&!issue.pull_request&&['open','closed'].includes(issue.state)?issue:null;
}

export async function openIssuesByNumber(fullName,numbers) {
  const out=[];
  for(let i=0;i<numbers.length;i+=5){
    const rows=await Promise.all(numbers.slice(i,i+5).map(async number=>{
      try{
        const issue=await getIssueByNumber(fullName,number);
        if(!issue||issue.state!=='open'||typeof issue.title!=='string'||!issue.title.trim()){
          throw githubError(409,'Issue #'+number+' 已关闭或不可导入，请返回列表刷新');
        }
        return issue;
      }catch(error){
        if(error.status===404)throw githubError(409,'Issue #'+number+' 已不存在，请返回列表刷新');
        throw error;
      }
    }));
    out.push(...rows);
  }
  return out;
}

export async function commitFiles(fullName, files, message, branch = 'main', {beforeWrite,expectedBase} = {}) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  if (!Array.isArray(files) || files.length === 0) throw githubError(400, '没有要提交的文件');
  const ref = await ghFetch('/repos/' + fullName + '/git/ref/heads/' + encodeURIComponent(branch), { token });
  const baseSha = ref.object.sha;
  if(expectedBase&&baseSha!==expectedBase)throw githubError(409,'待提交分支的起点已变化');
  const baseCommit = await ghFetch('/repos/' + fullName + '/git/commits/' + baseSha, { token });
  await beforeWrite?.();
  const tree = await ghFetch('/repos/' + fullName + '/git/trees', {
    token,
    method: 'POST',
    body: {
      base_tree: baseCommit.tree.sha,
      tree: files.map((f) => ({ path: f.path, mode: '100644', type: 'blob', content: f.content })),
    },
  });
  await beforeWrite?.();
  const commit = await ghFetch('/repos/' + fullName + '/git/commits', {
    token,
    method: 'POST',
    body: { message, tree: tree.sha, parents: [baseSha] },
  });
  await beforeWrite?.();
  await ghFetch('/repos/' + fullName + '/git/refs/heads/' + encodeURIComponent(branch), {
    token,
    method: 'PATCH',
    body: { sha: commit.sha, force: false },
  });
  return { sha: commit.sha, url: commit.html_url || '' };
}

export async function getPullRequest(fullName, number) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const pr = await ghFetch('/repos/' + fullName + '/pulls/' + number, { token });
  return {
    number: pr.number,
    title: pr.title || '',
    state: pr.state || 'open',
    url: pr.html_url || '',
    user: String((pr.user && pr.user.login) || ''),
    base: String((pr.base && pr.base.ref) || ''),
    head: String((pr.head && pr.head.ref) || ''),
    headRepo: String(pr.head?.repo?.full_name || ''),
    headSha: String(pr.head?.sha || ''),
    baseSha: String(pr.base?.sha || ''),
    changedFiles: Number(pr.changed_files) || 0,
    mergeable: pr.mergeable,
    merged: Boolean(pr.merged),
    mergeCommit: String(pr.merge_commit_sha || ''),
    mergedAt: typeof pr.merged_at==='string'&&Number.isFinite(Date.parse(pr.merged_at))?new Date(pr.merged_at).toISOString():null,
  };
}

export async function findPullByBranch(fullName,branch,base){
  const owner=fullName.split('/')[0];
  const query=new URLSearchParams({state:'all',head:owner+':'+branch,base,per_page:'20'});
  const rows=await ghFetch('/repos/'+fullName+'/pulls?'+query);
  const matches=Array.isArray(rows)?rows.filter(pr=>pr.head?.ref===branch&&pr.base?.ref===base&&
    pr.head?.repo?.full_name?.toLowerCase()===fullName.toLowerCase()):[];
  if(matches.length>1)throw githubError(409,'此分支有多条 PR，请在工作项上手动核对并关联');
  const [selected]=matches;
  return selected?getPullRequest(fullName,selected.number):null;
}

export async function getCommitChecks(fullName, sha) {
  if (!/^[a-f0-9]{40}$/i.test(sha)) throw githubError(422, '无效的提交 SHA');
  const base = '/repos/' + fullName + '/commits/' + sha;
  const [checks, statuses] = await Promise.all([
    ghFetch(base + '/check-runs?filter=latest&per_page=50'),
    ghFetch(base + '/status?per_page=50'),
  ]);
  const items = (Array.isArray(checks?.check_runs) ? checks.check_runs : []).map(item => ({
    name: String(item.name || '').slice(0,200), status: String(item.status || ''),
    conclusion: String(item.conclusion || ''),
  }));
  for (const item of Array.isArray(statuses?.statuses) ? statuses.statuses : []) {
    items.push({ name: String(item.context || '').slice(0,200), status: item.state === 'pending' ? 'in_progress' : 'completed',
      conclusion: item.state === 'error' ? 'failure' : String(item.state || '') });
  }
  return { sha, items, partial: Number(checks?.total_count) > 50 || Number(statuses?.total_count) > 50 };
}

export async function getPullRequestFiles(fullName, number, { page = 1, perPage = 30 } = {}) {
  const files = await ghFetch('/repos/' + fullName + '/pulls/' + number + '/files?per_page=' + perPage + '&page=' + page);
  if (!Array.isArray(files)) throw githubError(502, 'GitHub 未返回 PR 文件');
  return files.map((file) => ({
    filename: str(file.filename), status: str(file.status),
    additions: Number(file.additions) || 0, deletions: Number(file.deletions) || 0,
    patch: String(file.patch || '').slice(0, 50000),
    truncated: String(file.patch || '').length > 50000,
  }));
}

export async function createPullRequest(fullName, { title, body = '', head, base }) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const pr = await ghFetch('/repos/' + fullName + '/pulls', {
    token,
    method: 'POST',
    body: { title: str(title).slice(0, 200), body: str(body).slice(0, 5000), head, base },
  });
  return { number: pr.number, url: pr.html_url || '', state: pr.state || 'open' };
}

export async function mergePullRequest(fullName, number, method = 'squash', headSha) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const result = await ghFetch('/repos/' + fullName + '/pulls/' + number + '/merge', {
    token,
    method: 'PUT',
    body: { merge_method: ['merge', 'squash', 'rebase'].includes(method) ? method : 'squash', sha: headSha },
  });
  return { merged: Boolean(result.merged), sha: result.sha || '', message: result.message || '' };
}

export async function getBranchSha(fullName, branch) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const ref = await ghFetch('/repos/' + fullName + '/git/ref/heads/' + encodeURIComponent(branch), { token });
  return ref.object.sha;
}

const emptyRepository = error => error.upstreamStatus === 409 &&
  /^(?:the )?git repository is empty\.?$/i.test(error.message);

export async function scaffoldBase(fullName, branch) {
  try {
    const sha = await getBranchSha(fullName, branch);
    if (!/^[a-f0-9]{40}$/i.test(sha)) throw githubError(502, 'GitHub 未返回有效的默认分支提交');
    return sha;
  } catch (error) {
    if (error.upstreamStatus !== 404 && !emptyRepository(error)) throw error;
  }
  const path = '/repos/' + fullName;
  const repo = await ghFetch(path);
  if (repo?.full_name?.toLowerCase() !== fullName.toLowerCase() || repo.default_branch !== branch ||
    repo.archived !== false || repo.disabled === true) {
    throw githubError(409, 'GitHub 仓库或默认分支已变化，请同步仓库后重试');
  }
  const {data: branches, hasNext} = await ghFetch(path + '/branches?per_page=1', {page:true});
  if (!Array.isArray(branches)) throw githubError(502, 'GitHub 未返回可核对的分支列表');
  if (branches.length || hasNext) throw githubError(409, '默认分支不可用，仓库已有其他分支或刚完成初始化，请同步仓库后重试');
  try {
    await ghFetch(path + '/commits?per_page=1');
  } catch (error) {
    if (emptyRepository(error)) return null;
    throw error;
  }
  throw githubError(409, 'GitHub 未确认仓库为空，未创建初始提交');
}

export async function scaffoldBaseHasCode(fullName, sha) {
  const tree = await ghFetch('/repos/' + fullName + '/git/trees/' + sha);
  if (!Array.isArray(tree?.tree) || tree.truncated === true) {
    throw githubError(502, 'GitHub 未返回完整的仓库根目录，无法确认生成范围');
  }
  const allowed = new Set(['README.md', 'readme.md', 'LICENSE', 'LICENSE.md', '.gitignore']);
  return tree.tree.some(item => !allowed.has(item?.path) || item.type !== 'blob' || item.mode !== '100644');
}

export async function createBranchRef(fullName, branch, sha) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  await ghFetch('/repos/' + fullName + '/git/refs', {
    token,
    method: 'POST',
    body: { ref: 'refs/heads/' + branch, sha },
  });
  return { branch };
}

export async function compareBranches(fullName, base, head) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const data = await ghFetch('/repos/' + fullName + '/compare/' + encodeURIComponent(base) + '...' + encodeURIComponent(head), { token });
  return {
    status: data.status || '',
    aheadBy: Number(data.ahead_by) || 0,
    behindBy: Number(data.behind_by) || 0,
    totalFiles: Array.isArray(data.files) ? data.files.length : 0,
    commits: (Array.isArray(data.commits) ? data.commits : []).slice(-20).map((c) => ({
      sha: String(c.sha || '').slice(0, 7),
      message: String((c.commit && c.commit.message) || '').split('\n')[0],
      author: String((c.commit && c.commit.author && c.commit.author.name) || ''),
      date: String((c.commit && c.commit.author && c.commit.author.date) || ''),
    })),
    files: (Array.isArray(data.files) ? data.files : []).slice(0, 30).map((f) => ({
      filename: f.filename,
      status: f.status,
      additions: Number(f.additions) || 0,
      deletions: Number(f.deletions) || 0,
      patch: String(f.patch || '').slice(0, 4000),
      truncated: String(f.patch || '').length > 4000,
    })),
  };
}

export async function getRepoTree(fullName, branch = 'main') {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const tree = await ghFetch('/repos/' + fullName + '/git/trees/' + encodeURIComponent(branch) + '?recursive=1', { token });
  const skip = /(^|\/)(node_modules|dist|build|vendor|\.next|coverage|\.git)(\/|$)/i;
  return (Array.isArray(tree.tree) ? tree.tree : [])
    .filter((x) => (x.type === 'blob' || x.type === 'tree') && !skip.test(x.path))
    .map((x) => ({ path: x.path, type: x.type }))
    .slice(0, 400);
}

export async function getReadme(fullName) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  try {
    const readme = await ghFetch('/repos/' + fullName + '/readme', { token });
    const raw = readme && readme.content ? Buffer.from(readme.content, 'base64').toString('utf8') : '';
    return raw.slice(0, 6000);
  } catch {
    return '';
  }
}

export async function createIssue(fullName, { title, body = '' }) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const issue = await ghFetch('/repos/' + fullName + '/issues', {
    token,
    method: 'POST',
    body: { title: str(title).slice(0, 200), body: str(body).slice(0, 5000) },
  });
  return { number: issue.number, url: issue.html_url || '', title: issue.title };
}

export async function putFile(fullName, path, content, message = 'chore: update from Loom') {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  let sha = null;
  try {
    const existing = await ghFetch('/repos/' + fullName + '/contents/' + path, { token });
    sha = existing && existing.sha ? existing.sha : null;
  } catch {
    sha = null;
  }
  const body = { message, content: Buffer.from(String(content), 'utf8').toString('base64') };
  if (sha) body.sha = sha;
  const result = await ghFetch('/repos/' + fullName + '/contents/' + path, { token, method: 'PUT', body });
  return { path, url: result && result.content ? result.content.html_url : null };
}

export async function ensureWebhook(fullName) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const secret = await webhookSecret();
  const url = publicBaseUrl() + '/api/github/webhook';
  const hooks = await ghFetch('/repos/' + fullName + '/hooks', { token });
  const existing = (Array.isArray(hooks) ? hooks : []).find((h) => h.config && h.config.url === url);
  if (existing) return { id: existing.id, url };
  const hook = await ghFetch('/repos/' + fullName + '/hooks', {
    token,
    method: 'POST',
    body: {
      name: 'web',
      active: true,
      events: ['push', 'pull_request', 'issues'],
      config: { url, content_type: 'json', secret, insecure_ssl: '0' },
    },
  });
  return { id: hook.id, url };
}

export async function listUserRepos() {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const all = [];
  for (let page = 1; page <= 5; page += 1) {
    const list = await ghFetch('/user/repos?per_page=100&page=' + page + '&sort=updated&affiliation=owner,collaborator,organization_member', { token });
    if (!Array.isArray(list)) break;
    all.push(...list);
    if (list.length < 100) break;
  }
  return all.map((r) => ({
    fullName: r.full_name,
    name: r.name,
    owner: (r.owner && r.owner.login) || '',
    description: str(r.description),
    private: Boolean(r.private),
    fork: Boolean(r.fork),
    archived: Boolean(r.archived),
    language: r.language || null,
    defaultBranch: r.default_branch || 'main',
    updatedAt: r.updated_at || null,
    htmlUrl: r.html_url || '',
  }));
}

export async function getRepoExtras(fullName) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const [languages, contents, collaborators] = await Promise.all([
    ghFetch('/repos/' + fullName + '/languages', { token }).catch(() => ({})),
    ghFetch('/repos/' + fullName + '/contents/', { token }).catch(() => []),
    listRepoCollaborators(fullName, token).catch(() => null),
  ]);
  const dirs = Array.isArray(contents) ? contents.filter((x) => x.type === 'dir').map((x) => x.path) : [];
  return {
    languages: languages && typeof languages === 'object' ? languages : {},
    folders: dirs.slice(0, 12),
    collaborators,
  };
}

export async function listRepoCollaborators(fullName, tokenOverride) {
  const token = tokenOverride || await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const collaborators = [];
  for (let page = 1; ; page += 1) {
    const rows = await ghFetch('/repos/' + fullName + '/collaborators?per_page=100&affiliation=all&page=' + page, { token });
    if (!Array.isArray(rows)) throw githubError(502, 'GitHub 未返回协作者名单');
    collaborators.push(...rows);
    if (rows.length < 100) break;
  }
  return collaborators.map((member) => ({
    githubId: Number(member.id) || 0,
    login: str(member.login),
    name: str(member.name) || str(member.login),
  })).filter((member) => member.login);
}

export function repoNameFrom(name, fallback = 'weft-project') {
  const raw = str(name).toLowerCase()
    .replace(/[^a-z0-9._-]+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[-.]+|[.-]+$/g, '')
    .slice(0, 80);
  return raw || fallback;
}

function normalizeRepo(repo, fallbackOwner) {
  const owner = (repo.owner && repo.owner.login) || fallbackOwner;
  return {
    owner,
    repo: repo.name,
    fullName: owner + '/' + repo.name,
    url: repo.html_url || 'https://github.com/' + owner + '/' + repo.name,
    private: repo.private !== false,
    defaultBranch: repo.default_branch || 'main',
    createdAt: repo.created_at || nowIso(),
    description: str(repo.description),
    language: repo.language || null,
    fork: Boolean(repo.fork),
    archived: Boolean(repo.archived),
    updatedAt: repo.updated_at || null,
  };
}

export async function createRepo({ name, privateRepo = true, description = '' }) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const repo = await ghFetch('/user/repos', {
    token,
    method: 'POST',
    body: { name: repoNameFrom(name), private: Boolean(privateRepo), description: str(description).slice(0, 300), auto_init: true },
  });
  return normalizeRepo(repo);
}

export async function getRepo(fullName) {
  const token = await githubToken();
  if (!token) throw githubError(400, '还没有连接 GitHub');
  const repo = await ghFetch('/repos/' + fullName, { token });
  return normalizeRepo(repo, fullName.split('/')[0]);
}

async function fetchCommits(fullName) {
  const token = await githubToken();
  try {
    const list = await ghFetch('/repos/' + fullName + '/commits?per_page=8', { token });
    return (Array.isArray(list) ? list : []).map((c) => ({
      sha: (c.sha || '').slice(0, 7),
      message: String((c.commit && c.commit.message) || '').split('\n')[0],
      author: String((c.commit && c.commit.author && c.commit.author.name) || (c.author && c.author.login) || ''),
      date: String((c.commit && c.commit.author && c.commit.author.date) || ''),
      url: c.html_url || '',
    }));
  } catch (err) {
    if (err.upstreamStatus === 404 || emptyRepository(err)) return [];
    throw err;
  }
}

async function fetchPulls(fullName) {
  const token = await githubToken();
  const list = await ghFetch('/repos/' + fullName + '/pulls?state=open&per_page=10', { token }).catch(error => {
    if (emptyRepository(error)) return [];
    throw error;
  });
  return (Array.isArray(list) ? list : []).map((p) => ({
    number: p.number,
    title: String(p.title || ''),
    state: p.state || 'open',
    url: p.html_url || '',
    user: String((p.user && p.user.login) || ''),
    head: String((p.head && p.head.ref) || ''),
    headSha: String(p.head?.sha || ''),
    baseSha: String(p.base?.sha || ''),
    base: String((p.base && p.base.ref) || ''),
  }));
}

export async function syncRepo(github) {
  const base = await getRepo(github.owner + '/' + github.repo);
  const [commits, pulls] = await Promise.all([
    fetchCommits(base.fullName),
    fetchPulls(base.fullName).catch(()=>{throw githubError(502,'GitHub 暂时无法返回 PR 列表。请检查仓库权限后重试');}),
  ]);
  return { ...base, commits, pulls, syncedAt: nowIso() };
}

export async function closePullRequest(fullName, number) {
  if (!Number.isSafeInteger(number) || number < 1) throw githubError(422, 'PR 编号无效');
  const pr=await ghFetch('/repos/'+fullName+'/pulls/'+number,{method:'PATCH',body:{state:'closed'}});
  return {closed:pr.state==='closed',pr:number};
}
