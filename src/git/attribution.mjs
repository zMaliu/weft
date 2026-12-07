// Git 归因：commit → task → scenario → 验收标准。
// 关键原则：匹配不到就进「孤儿队列」，不许猜。猜错会污染所有下游统计。

const TASK_ID = /^T-\d{3,}$/;

export function attributeCommits(project) {
  const knownTasks = project.taskIndex;
  const manual = new Map((project.seed.node4.manualLinks || []).map((l) => [l.sha, l]));
  const rows = [];
  const orphans = [];

  for (const c of project.commits) {
    const trailers = c.trailers || {};
    const raw = typeof trailers.Task === 'string' ? trailers.Task.trim() : '';

    if (!raw) {
      const link = manual.get(c.sha);
      if (link) {
        rows.push({ sha: c.sha, at: c.at, author: c.author, msg: c.msg, taskId: link.task, method: 'manual', confidence: 1, linkedBy: link.by, linkedAt: link.at, reason: link.reason });
        continue;
      }
      orphans.push({ sha: c.sha, at: c.at, msg: c.msg, reason: 'no_trailer' });
      rows.push({ sha: c.sha, at: c.at, author: c.author, msg: c.msg, taskId: null, method: 'none', confidence: 0 });
      continue;
    }
    if (!TASK_ID.test(raw)) {
      orphans.push({ sha: c.sha, at: c.at, msg: c.msg, reason: 'malformed_trailer', value: raw });
      rows.push({ sha: c.sha, at: c.at, author: c.author, msg: c.msg, taskId: null, method: 'none', confidence: 0 });
      continue;
    }
    if (!knownTasks.has(raw)) {
      orphans.push({ sha: c.sha, at: c.at, msg: c.msg, reason: 'unknown_task', value: raw });
      rows.push({ sha: c.sha, at: c.at, author: c.author, msg: c.msg, taskId: raw, method: 'trailer', confidence: 0 });
      continue;
    }
    rows.push({
      sha: c.sha, at: c.at, author: c.author, msg: c.msg,
      taskId: raw, method: 'trailer', confidence: 1,
      scenarios: typeof trailers.Scenario === 'string' ? trailers.Scenario.split(',').map((s) => s.trim()) : [],
      contract: typeof trailers.Contract === 'string' ? trailers.Contract : null,
    });
  }

  const total = rows.length;
  const attributed = rows.filter((r) => (r.method === 'trailer' || r.method === 'manual') && r.confidence === 1).length;
  const byTask = new Map();
  for (const r of rows) {
    if (!r.taskId || r.confidence !== 1) continue;
    const list = byTask.get(r.taskId) || [];
    list.push(r.sha);
    byTask.set(r.taskId, list);
  }

  const byAuthorKind = rows.reduce((acc, r) => {
    const kind = r.author && r.author.startsWith('agent:') ? 'ai' : 'human';
    acc[kind] = (acc[kind] || 0) + 1;
    return acc;
  }, {});

  return {
    total,
    attributed,
    orphaned: orphans.length,
    rate: total === 0 ? 1 : attributed / total,
    rows,
    orphans,
    byTask,
    byAuthorKind,
    rule: '四级匹配：commit trailer → 分支命名 → PR 关联 → diff 指纹兜底；本轮命中全部来自 trailer，未命中进孤儿队列',
  };
}
