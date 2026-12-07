// GitHub 自动同步：后台定时刷新所有已关联仓库（提交/PR/元信息），
// 并在打开项目时做 stale-while-revalidate。

import { createProjectFromGithub, deleteProject, findProjectByGithub, listGithubProjectDocs, readProject, saveGithub, saveProject } from './store.mjs';
import { ensureWebhook, getRepoExtras, githubStatus, listIssues, listUserRepos, syncBranches, syncRepo } from './github.mjs';

const state = {
  running: false,
  startedAt: null,
  lastRun: null,
  lastResult: null,
  lastError: null,
};

let timer = null;
let inflight = null;

export function githubSyncState() {
  return { ...state };
}

async function updateTasksFromIssues(doc) {
  let issues = null;
  try {
    issues = await listIssues(doc.github.fullName);
  } catch {
    return;
  }
  const tasks = doc.framework.tasks || [];
  let changed = false;
  if (tasks.length === 0) {
    const open = issues.filter((x) => x.state === 'open').slice(0, 10);
    if (open.length) {
      doc.framework.tasks = open.map((issue, index) => ({
        id: 'T' + (index + 1),
        module: (doc.framework.modules[0] && doc.framework.modules[0].id) || '',
        title: issue.title,
        estimate: 3,
        status: 'todo',
        blocker: '',
        note: '来自 GitHub issue',
        issue: issue.number,
      }));
      changed = true;
    }
  } else {
    const commitMentions = (num) => (doc.github.commits || []).some((c) => String(c.message || '').includes('#' + num));
    for (const task of tasks) {
      if (!task.issue) continue;
      const issue = issues.find((x) => x.number === task.issue);
      if (!issue) continue;
      let next = task.status;
      if (issue.state === 'closed') next = 'done';
      else if (next !== 'done' && commitMentions(task.issue)) next = 'doing';
      if (next !== task.status) {
        task.status = next;
        changed = true;
      }
    }
  }
  if (changed) await saveProject(doc);
}

async function ensureWebhookFor(doc) {
  try {
    // 每次都确认 hook 还在：仓库改名/转移后旧 hook 会被 GitHub 删除。
    const hook = await ensureWebhook(doc.github.fullName);
    if (doc.github.webhookId !== hook.id || doc.github.webhookUrl !== hook.url || doc.github.webhookError) {
      doc.github = { ...doc.github, webhookId: hook.id, webhookUrl: hook.url, webhookError: null };
      await saveGithub(doc, doc.github);
    }
  } catch (err) {
    if (doc.github.webhookError !== err.message) {
      doc.github = { ...doc.github, webhookError: err.message };
      await saveGithub(doc, doc.github);
    }
  }
}

async function syncOne(doc) {
  try {
    const previousFullName = doc.github.fullName;
    const [repo, branches] = await Promise.all([
      syncRepo(doc.github),
      syncBranches(doc.github.fullName, doc.github.branches).catch(() => doc.github.branches || []),
    ]);
    const renamed = previousFullName && repo.fullName && previousFullName.toLowerCase() !== repo.fullName.toLowerCase();
    doc.github = { ...doc.github, ...repo, branches, syncError: null, lastAttemptAt: new Date().toISOString() };
    if (renamed) {
      // 仓库改名/转移后旧 webhook 会失效，重新注册。
      doc.github.webhookId = 0;
      doc.github.webhookUrl = null;
      doc.github.webhookError = null;
    }
    if (doc.project.origin && doc.project.origin.kind === 'github') {
      // GitHub 导入的项目名跟随 owner/repo（改名/转移后同步更新）。
      if (String(doc.project.name).includes('/') && doc.project.name !== repo.fullName) doc.project.name = repo.fullName;
      doc.project.origin.repo = repo.fullName;
    }
    await saveGithub(doc, doc.github);
    await updateTasksFromIssues(doc);
    await ensureWebhookFor(doc);
    return doc.github;
  } catch (err) {
    const missing = err.status === 404;
    doc.github = {
      ...doc.github,
      syncError: missing ? '仓库已在 GitHub 删除或无权访问' : err.message,
      repoMissing: missing,
      missingSince: missing ? (doc.github.missingSince || new Date().toISOString()) : null,
      lastAttemptAt: new Date().toISOString(),
    };
    const isImportedMirror = doc.project.origin && doc.project.origin.kind === 'github';
    const hasLocalWork = (doc.framework.tasks || []).length > 0 || (doc.progress.decisions || []).length > 0;
    if (missing && isImportedMirror && !hasLocalWork) {
      await deleteProject(doc.project.id);
      return { deleted: true, fullName: doc.github.fullName };
    }
    await saveGithub(doc, doc.github);
    throw err;
  }
}

export async function syncProjectByRepo(fullName) {
  const doc = await findProjectByGithub(fullName);
  if (!doc) return null;
  try {
    return await syncOne(doc);
  } catch {
    return null;
  }
}

export async function ensureWebhookForDoc(doc) {
  return ensureWebhookFor(doc);
}

async function removeNonOwnedProjects(login) {
  if (!login) return 0;
  const docs = await listGithubProjectDocs();
  let removed = 0;
  for (const doc of docs) {
    if (doc.github.owner && doc.github.owner.toLowerCase() !== login.toLowerCase()) {
      await deleteProject(doc.project.id);
      removed += 1;
    }
  }
  return removed;
}

async function autoImportOwnRepos(login) {
  if (!login) return 0;
  if (process.env.LOOM_GITHUB_AUTO_IMPORT === '0') return 0;
  const repos = await listUserRepos();
  const own = repos.filter((r) => r.owner.toLowerCase() === login.toLowerCase() && !r.archived);
  const docs = await listGithubProjectDocs();
  const known = new Set(docs.map((d) => String(d.github.fullName).toLowerCase()));
  let imported = 0;
  for (const repo of own) {
    if (known.has(repo.fullName.toLowerCase())) continue;
    try {
      const [synced, extras] = await Promise.all([
        syncRepo({ owner: repo.owner, repo: repo.name }),
        getRepoExtras(repo.fullName),
      ]);
      const doc = await createProjectFromGithub({
        ...synced,
        fullName: repo.fullName,
        languages: extras.languages,
        folders: extras.folders,
      });
      await ensureWebhookFor(doc);
      imported += 1;
    } catch {
      /* 单个仓库导入失败，下次再试 */
    }
  }
  return imported;
}

async function mapLimit(list, limit, fn) {
  const out = [];
  let cursor = 0;
  const workers = Array.from({ length: Math.min(limit, list.length) }, async () => {
    while (cursor < list.length) {
      const index = cursor;
      cursor += 1;
      out[index] = await fn(list[index], index);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function syncAll(reason = 'auto') {
  if (inflight) return inflight;
  state.running = true;
  state.startedAt = new Date().toISOString();
  const started = Date.now();
  inflight = (async () => {
    try {
      const status = await githubStatus();
      if (!status.connected) {
        state.lastRun = new Date().toISOString();
        state.lastResult = { total: 0, updated: 0, failed: 0, reason: 'not-connected' };
        state.lastError = null;
        return state.lastResult;
      }
      const removedOther = await removeNonOwnedProjects(status.login);
      const docs = await listGithubProjectDocs();
      const results = await mapLimit(docs, 3, async (doc) => {
        try {
          const value = await syncOne(doc);
          return { ok: true, deleted: Boolean(value && value.deleted), id: doc.project.id, fullName: doc.github.fullName };
        } catch (err) {
          return { ok: false, id: doc.project.id, fullName: doc.github.fullName, error: err.message };
        }
      });
      const failed = results.filter((x) => !x.ok);
      const removed = results.filter((x) => x.ok && x.deleted).length;
      const imported = await autoImportOwnRepos(status.login);
      state.lastRun = new Date().toISOString();
      state.lastResult = {
        total: docs.length,
        updated: docs.length - failed.length - removed,
        removed,
        removedOther,
        imported,
        failed: failed.length,
        durationMs: Date.now() - started,
        reason,
        errors: failed.slice(0, 3).map((x) => ({ fullName: x.fullName, error: x.error })),
      };
      state.lastError = failed.length ? failed[0].error : null;
      return state.lastResult;
    } catch (err) {
      state.lastRun = new Date().toISOString();
      state.lastError = err.message;
      state.lastResult = { total: 0, updated: 0, failed: 0, error: err.message, reason };
      throw err;
    } finally {
      state.running = false;
      inflight = null;
    }
  })();
  return inflight;
}

export function startAutoSync(intervalMs = 60 * 1000) {
  if (timer || process.env.LOOM_GITHUB_SYNC_DISABLE === '1') return;
  timer = setInterval(() => {
    syncAll('timer').catch(() => {});
  }, intervalMs);
  if (timer.unref) timer.unref();
  const boot = setTimeout(() => {
    syncAll('boot').catch(() => {});
  }, 3000);
  if (boot.unref) boot.unref();
}

const refreshing = new Set();

export async function ensureProjectGithubFresh(projectId, maxAgeMs = 60 * 1000) {
  if (refreshing.has(projectId)) return null;
  refreshing.add(projectId);
  try {
    return await refreshIfStale(projectId, maxAgeMs);
  } finally {
    refreshing.delete(projectId);
  }
}

async function refreshIfStale(projectId, maxAgeMs) {
  const doc = await readProject(projectId);
  if (!doc || !doc.github) return null;
  const syncedAt = doc.github.syncedAt ? Date.parse(doc.github.syncedAt) : 0;
  if (syncedAt && Date.now() - syncedAt < maxAgeMs) return null;
  try {
    return await syncOne(doc);
  } catch {
    return null;
  }
}
