// GitHub 自动同步：后台定时刷新所有已关联仓库（提交/PR/元信息），
// 并在打开项目时做 stale-while-revalidate。

import { createProjectFromGithub, deleteProject, findProjectByGithub, listGithubProjectDocs, readProject, updateProject, projectMember, projectOwnerLogin, v2Error, V2_DIR } from './store.mjs';
import { ensureWebhook, getIssueByNumber, getPullRequest, getRepoExtras, githubStatus, listIssues, listRepoCollaborators, listUserRepos, syncBranches, syncRepo } from './github.mjs';
import {canSyncApprovedReview,matchesScaffoldPull,recordReviewedMerge,setTaskPull} from './handoff.mjs';
import { syncWorkspace } from './workspace.mjs';
import { copyFile, mkdir, chmod } from 'node:fs/promises';
import { join } from 'node:path';
import { safeText } from './redact.mjs';

const state = {
  running: false,
  startedAt: null,
  lastRun: null,
  lastResult: null,
  lastError: null,
};

let timer = null;
let inflight = null;
let onMergeSynced;

export function setMergeSyncListener(listener){
  onMergeSynced=listener;
}

export function githubSyncState() {
  return { ...state };
}

function applyIssues(doc, issues) {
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
    const commitMentions = (num) => (doc.github.commits || []).some((c) => new RegExp('(^|[^A-Za-z0-9])#' + Number(num) + '(?![0-9])').test(String(c.message || '')));
    for (const task of tasks) {
      if (!task.issue) continue;
      const issue = issues.find((x) => x.number === task.issue);
      if (!issue) continue;
      let next = task.status;
      if (issue.state === 'closed') next = 'done';
      else if (next === 'todo' && commitMentions(task.issue)) next = 'doing';
      if (next !== task.status) {
        task.status = next;
        changed = true;
      }
    }
  }
  return changed;
}

export async function syncTaskPulls(doc,number,{authorize}={}){
  const pullSync={recovered:[],unresolved:[],unavailable:[]};
  const repo=doc.github?.fullName;
  if(!repo||doc.project.archived)return {doc,pullSync};
  const eligible=pr=>!number||pr===number;
  const approvals=doc.reviews.filter(review=>canSyncApprovedReview(review)&&eligible(review.pr)&&
    !doc.reviews.some(other=>other.pr===review.pr&&other.status==='merged'&&other.commit===review.commit&&other.base===review.base));
  const linked=doc.framework.tasks.filter(t=>t.pull?.repo===repo&&(number?t.pull.number===number:t.pull.state==='open')).map(t=>t.pull.number);
  const scaffold=doc.scaffold;
  const scaffoldPr=scaffold?.pr&&scaffold.status!=='merged'&&eligible(scaffold.pr)&&
    (!scaffold.prUrl||scaffold.prUrl.toLowerCase()===('https://github.com/'+repo+'/pull/'+scaffold.pr).toLowerCase())?scaffold.pr:null;
  const ids=[...new Set([...approvals.map(review=>review.pr),...linked,...(scaffoldPr?[scaffoldPr]:[])])];
  if(!ids.length)return {doc,pullSync};
  const updates=new Map();
  for(let i=0;i<ids.length;i+=6){
    const batch=await Promise.all(ids.slice(i,i+6).map(id=>getPullRequest(repo,id).catch(()=>null)));
    for(const [index,pr] of batch.entries())if(pr?.headSha&&pr.number===ids[i+index])updates.set(pr.number,pr);
  }
  const recovered=[];
  const next=await updateProject(doc.project.id,current=>{
    authorize?.(current,repo);
    if(current.github?.fullName!==repo||current.project.archived)return false;
    let changed=false;
    for(const prior of approvals){
      const pr=updates.get(prior.pr);
      const review=current.reviews.find(r=>r.id===prior.id);
      if(!pr||!review||!canSyncApprovedReview(review)||review.human.approvalId!==prior.human.approvalId||
        review.commit!==prior.commit||review.base!==prior.base||
        current.reviews.some(other=>other.pr===review.pr&&other.status==='merged'&&other.commit===review.commit&&other.base===review.base))continue;
      if(recordReviewedMerge(current,review,pr,'GitHub 同步',{observed:true})){
        recovered.push({pr:review.pr,commit:review.mergeCommit});
        changed=true;
      }
    }
    for(const task of current.framework.tasks){
      if(task.pull?.repo!==repo||task.pull.state==='merged')continue;
      const pr=updates.get(task.pull.number);
      if(!pr)continue;
      const original=doc.framework.tasks.find(t=>t.id===task.id);
      if(JSON.stringify(original?.pull)!==JSON.stringify(task.pull))continue;
      const before=JSON.stringify([task.pull,task.status]);
      setTaskPull(task,repo,pr);
      if(task.aiRun?.pr===pr.number&&(!task.aiRun.repo||task.aiRun.repo===repo)){
        const status=pr.merged?'merged':pr.state==='closed'?'closed':'pr_open';
        if(task.aiRun.status!==status){task.aiRun.status=status;changed=true;}
      }
      if(JSON.stringify([task.pull,task.status])!==before)changed=true;
    }
    const framework=updates.get(scaffoldPr);
    if(framework&&JSON.stringify(current.scaffold)===JSON.stringify(scaffold)&&matchesScaffoldPull(scaffold,repo,framework)){
      const status=framework.merged?'merged':framework.state==='closed'?'closed':'pr_open';
      if(status!==scaffold.status){
        current.scaffold.status=status;
        if(framework.merged&&framework.mergedAt)current.scaffold.mergedAt=framework.mergedAt;
        changed=true;
      }
      const index=current.github.pulls.findIndex(row=>row.number===framework.number);
      if(framework.state==='open'&&!framework.merged){
        const {number,state,url,user,base,head,headSha,baseSha}=framework;
        const item={number,title:framework.title||'初版 Web 框架',state,url:url||scaffold.prUrl,user,base,head,headSha,baseSha};
        if(index<0){current.github.pulls.unshift(item);changed=true;}
        else if(Object.keys(item).some(key=>current.github.pulls[index][key]!==item[key])){
          Object.assign(current.github.pulls[index],item);changed=true;
        }
      }else if(index>=0){current.github.pulls.splice(index,1);changed=true;}
    }
    return changed;
  });
  if(recovered.length&&onMergeSynced){
    try{await onMergeSynced(next,recovered);}catch{/* Project JSON remains authoritative. */}
  }
  pullSync.recovered=recovered.map(({pr})=>pr);
  pullSync.unavailable=ids.filter(id=>!updates.has(id));
  pullSync.unresolved=[...new Set(approvals.filter(prior=>updates.has(prior.pr)&&next.reviews.some(review=>
    review.id===prior.id&&canSyncApprovedReview(review)&&review.human.approvalId===prior.human.approvalId)&&
    !next.reviews.some(review=>review.status==='merged'&&review.pr===prior.pr&&review.commit===prior.commit&&review.base===prior.base))
    .map(review=>review.pr))];
  return {doc:next,pullSync};
}

async function updateTasksFromIssues(doc,number) {
  const { fullName } = doc.github;
  let issues;
  try {
    if(number&&doc.framework.tasks.length){
      if(!doc.framework.tasks.some(task=>task.issue===number))return doc;
      const issue=await getIssueByNumber(fullName,number);
      if(!issue)return doc;
      issues=[issue];
    }else issues=await listIssues(fullName);
  } catch {
    return doc;
  }
  return updateProject(doc.project.id, (current) => {
    if (current.project.archived || current.github?.fullName !== fullName) return false;
    return applyIssues(current, issues);
  });
}

async function ensureWebhookFor(doc) {
  const fullName = doc.github.fullName;
  let patch;
  try {
    // 每次都确认 hook 还在：仓库改名/转移后旧 hook 会被 GitHub 删除。
    const hook = await ensureWebhook(fullName);
    patch = { webhookId: hook.id, webhookUrl: hook.url, webhookError: null };
  } catch (err) {
    patch = { webhookError: err.message };
  }
  const next = await updateProject(doc.project.id, (current) => {
    if (current.project.archived || current.github?.fullName !== fullName) return false;
    if (Object.entries(patch).every(([key, value]) => current.github[key] === value)) return false;
    Object.assign(current.github, patch);
  });
  doc.github = next.github;
}

export async function syncProjectTeam(doc) {
  if (!doc.github) throw v2Error(400, '请先关联 GitHub 仓库');
  const fullName = doc.github.fullName;
  const collaborators = await listRepoCollaborators(fullName);
  return updateProject(doc.project.id, (current) => {
    if (current.github?.fullName !== fullName) throw v2Error(409, '仓库已更新，请重新同步团队');
    if(current.project.archived)throw v2Error(409,'归档项目只读');
    const team = current.team;
    const owner = projectOwnerLogin(current);
    const ownerId = team.members.find((member) => member.login.toLowerCase() === owner)?.githubId;
    const roster = [...collaborators];
    if (!roster.some((member) => member.login.toLowerCase() === owner || (ownerId && member.githubId === ownerId))) {
      roster.unshift({ githubId: ownerId || 0, login: owner, name: owner });
    }
    team.members = roster.map((member) => {
      const previous = projectMember(current, { id: member.githubId, login: member.login });
      return { role: '', modules: [], editModules: [], editTasks: [], ...previous, ...member, name: previous?.name || member.name };
    });
    const ownerRecord = team.members.find((member) => ownerId ? member.githubId === ownerId : member.login.toLowerCase() === owner);
    team.owner = ownerRecord?.name || owner;
    team.ownerLogin = ownerRecord?.login || owner;
    team.githubSyncedAt = new Date().toISOString();
  });
}

const teamRefreshes=new Map();
export function refreshProjectTeam(doc){
  if(!doc.github)return Promise.reject(v2Error(400,'请先关联 GitHub 仓库'));
  const key=doc.project.id+':'+doc.github.fullName;
  if(!teamRefreshes.has(key)){
    teamRefreshes.set(key,syncProjectTeam(doc).finally(()=>teamRefreshes.delete(key)));
  }
  return teamRefreshes.get(key);
}

async function syncOne(doc,number,issueNumber) {
  if (doc.project.archived) return doc.github;
  const previousFullName = doc.github.fullName;
  try {
    const [repo, branches] = await Promise.all([
      syncRepo(doc.github),
      syncBranches(doc.github.fullName, doc.github.branches).catch(() => doc.github.branches || []),
    ]);
    const latest=await saveRepositoryRefresh(doc,{...repo,branches});
    if (latest.project.archived || latest.github?.fullName !== repo.fullName) return latest.github;
    const {doc:updated} = await syncTaskPulls(await updateTasksFromIssues(latest,issueNumber),number);
    if (!updated.project.archived && updated.github?.fullName === repo.fullName) {
      const lastTeamSync = Date.parse(updated.team.githubSyncedAt || '') || 0;
      if (Date.now() - lastTeamSync > 5 * 60 * 1000) await refreshProjectTeam(updated).catch(() => {});
      await ensureWebhookFor(updated);
      if (updated.workspace?.enabled) {
        try {
          const result = await syncWorkspace(updated, { initialize: true });
          const { path: workspacePath, ...workspace } = result;
          void workspacePath;
          await updateProject(updated.project.id, (current) => { current.workspace = workspace; });
        } catch (error) {
          await updateProject(updated.project.id, (current) => {
            current.workspace.status = 'error';
            current.workspace.message = String(error.message || '工作区同步失败').slice(0, 500);
          }).catch(() => {});
        }
      }
    }
    return updated.github;
  } catch (err) {
    const latest = await readProject(doc.project.id);
    if (!latest || latest.project.archived || latest.github?.fullName !== previousFullName) throw err;
    const missing = err.status === 404;
    const isImportedMirror = latest.project.origin?.kind === 'github';
    const summary = latest.clarify.summary;
    const hasLocalWork = Boolean(
      (summary && (summary.users || summary.goal || summary.inScope.length || summary.outOfScope.length || summary.constraints.length || summary.success.length)) ||
      latest.clarify.qa.length || latest.clarify.questions.length || latest.framework.modules.length || latest.framework.tech.length ||
      latest.framework.interfaces.length || latest.framework.tasks.length || latest.architecture.layers.length || latest.architecture.folders.length ||
      latest.architecture.decisions.length || latest.scenarios.length || latest.scenarioDraft || latest.taskPlanDraft || latest.reviews.length ||
      latest.scaffold || latest.progress.decisions.length || latest.progress.advice
    );
    if (missing && isImportedMirror && !hasLocalWork) {
      const source = join(V2_DIR, latest.project.id + '.json');
      const backups = join(V2_DIR, '..', 'deleted-project-backups');
      await mkdir(backups, { recursive: true, mode: 0o700 });
      await chmod(backups, 0o700).catch(() => {});
      await copyFile(source, join(backups, latest.project.id + '-' + Date.now() + '.json'));
      await deleteProject(doc.project.id);
      return { deleted: true, fullName: previousFullName };
    }
    await updateProject(doc.project.id, (current) => {
      if (current.project.archived || current.github?.fullName !== previousFullName) return false;
      const attemptedAt = new Date().toISOString();
      Object.assign(current.github, {
        syncError: missing ? '仓库已在 GitHub 删除或无权访问' : safeText(err.message,500),
        repoMissing: missing,
        missingSince: missing ? (current.github.missingSince || attemptedAt) : null,
        lastAttemptAt: attemptedAt,
      });
    });
    throw err;
  }
}

export function saveRepositoryRefresh(doc,repo,{authorize}={}){
  const previousFullName=doc.github.fullName;
  const renamed=repo.fullName&&previousFullName.toLowerCase()!==repo.fullName.toLowerCase();
  return updateProject(doc.project.id,current=>{
    authorize?.(current);
    if(current.project.archived||current.github?.fullName!==previousFullName)return false;
    current.github={...current.github,...repo,syncError:null,repoMissing:false,missingSince:null,lastAttemptAt:new Date().toISOString()};
    if(renamed){
      const previousOwner=previousFullName.split('/')[0].toLowerCase();
      if(projectOwnerLogin(current)===previousOwner&&repo.owner.toLowerCase()!==previousOwner){
        current.team.owner=repo.owner;
        current.team.ownerLogin=repo.owner;
        current.team.githubSyncedAt=null;
      }
      current.github.webhookId=0;
      current.github.webhookUrl=null;
      current.github.webhookError=null;
    }
    if(current.project.origin?.kind==='github'){
      if(current.project.name.includes('/'))current.project.name=repo.fullName;
      current.project.origin.repo=repo.fullName;
    }
  });
}

export async function syncProjectByRepo(fullName,number,issueNumber) {
  const doc = await findProjectByGithub(fullName);
  if (!doc) return null;
  try {
    return await syncOne(doc,number,issueNumber);
  } catch {
    return null;
  }
}

export async function ensureWebhookForDoc(doc) {
  return ensureWebhookFor(doc);
}

async function autoImportOwnRepos(login) {
  if (!login) return 0;
  if (process.env.LOOM_GITHUB_AUTO_IMPORT !== '1') return 0;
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
        collaborators: extras.collaborators,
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
      const docs = (await listGithubProjectDocs()).filter((doc) => !doc.project.archived);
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
  if (!doc || !doc.github || doc.project.archived) return null;
  const syncedAt = doc.github.syncedAt ? Date.parse(doc.github.syncedAt) : 0;
  if (syncedAt && Date.now() - syncedAt < maxAgeMs) return null;
  try {
    return await syncOne(doc);
  } catch {
    return null;
  }
}
