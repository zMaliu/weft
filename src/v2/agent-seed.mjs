import {safeText} from './redact.mjs';
import {createHash} from 'node:crypto';

export function seedId(id) {
  if (!/^[pi]_[a-f0-9]{8}$/.test(id)) throw new Error('无效的项目或想法编号');
  return 't_' + id.slice(2);
}

export const alternateThreadId=id=>'t_'+createHash('sha256').update(id).digest('hex').slice(0,8);

export function seedThread(doc, kind, at, { migrated = false, id } = {}) {
  const project = kind === 'project' ? doc.project : null;
  const owner = doc.team?.ownerLogin;
  const thread = {
    id: id || seedId(project?.id || doc.id), kind,
    projectId: project?.id || doc.projectId || null,
    ideaId: project?.origin?.ideaId || (!project ? doc.id : null),
    title: safeText(project?.name || doc.name || '未命名会话', 80),
    createdBy: owner ? { login: owner, name: doc.team.owner || owner } : null,
    createdAt: project?.createdAt || doc.createdAt || at,
    updatedAt: at, archived: Boolean(project?.archived || doc.archived || (!project && doc.projectId)),
    activeRunId: null, summary: null,
  };
  const events = [];
  const append = (type, data) => events.push({ seq: events.length + 1, at, runId: null, type, actor: { kind: 'system' }, data });
  const notice = (code, message) => append('system.notice', { tone: 'info', code, message });
  const pair = (q, a) => {
    if (!String(q || '').trim() || !String(a || '').trim()) return;
    append('user.message', { text: safeText(q), seeded: true });
    append('assistant.message', { text: safeText(a), seeded: true });
  };
  append('thread.created', { kind, projectId: thread.projectId, ideaId: thread.ideaId, title: thread.title });
  if (migrated) notice('MIGRATED', '旧项目内容已保留，可在智能体时间线继续协作。');
  if (project) {
    for (const qa of doc.clarify?.qa || []) pair(qa?.q || qa?.question || qa?.[0], qa?.a || qa?.answer || qa?.[1]);
    for (const entry of (doc.dialogue || []).slice(-80)) pair(entry.message, entry.reply);
    if (doc.progress?.advice) notice('LEGACY_ADVICE', safeText(typeof doc.progress.advice === 'string' ? doc.progress.advice : JSON.stringify(doc.progress.advice), 800));
    if (doc.scenarioDraft?.scenarios?.length) notice('LEGACY_SCENARIO_DRAFT', '保留旧版场景草稿 ' + doc.scenarioDraft.scenarios.length + ' 条。');
    if (doc.scaffold?.status === 'merged' && migrated) notice('LEGACY_SCAFFOLD_FIX', '框架记录已对齐已合并的 PR。');
    if (!doc.baseline && migrated) notice('LEGACY_BASELINE_INCOMPLETE', '开始 AI 编码前请确认开发基线。');
  } else if (doc.projectId) {
    notice('TRANSFERRED', '想法已转入项目，原会话保留为只读。');
  }
  thread.lastSeq = events.length;
  thread.lastEventAt = at;
  return { thread, events };
}
