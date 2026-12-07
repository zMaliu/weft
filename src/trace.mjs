// 追溯：从任意一个 ID 出发，向上游问「为什么存在」，向下游问「影响到谁」。
// 追溯只读图谱与归因结果，不猜任何关系。

import { attributeCommits } from './git/attribution.mjs';
import { STATE } from './spec/model.mjs';

const KIND_RULES = [
  ['module', /^MOD-/, '模块'],
  ['scenario', /^SC-/, '场景'],
  ['acceptance', /^AC-/, '验收标准'],
  ['contract', /^API-/, '契约'],
  ['task', /^T-/, '任务'],
  ['evidence', /^EV-/, '证据'],
  ['commit', /^[0-9a-f]{7,40}$/i, '提交'],
];

export function kindOf(id) {
  for (const [kind, pattern, cn] of KIND_RULES) {
    if (pattern.test(id)) return { kind, cn };
  }
  return null;
}

export function traceEntity(project, rawId) {
  const id = String(rawId || '').trim();
  const kind = kindOf(id);
  if (!kind) return null;

  const facts = [];
  const relations = [];
  const relate = (dir, rkind, rid, title, detail) => {
    relations.push({ dir, kind: rkind, id: rid, title: title || rid, detail: detail || '' });
  };
  const fact = (k, v) => {
    if (v !== undefined && v !== null && v !== '') facts.push({ k, v: String(v) });
  };

  let title = id;
  let resolved = true;

  if (kind.kind === 'module') {
    const m = project.moduleIndex.get(id);
    if (!m) resolved = false;
    else {
      title = m.id + ' ' + m.name;
      fact('层级', m.level === 2 ? '二级模块' : '一级模块');
      fact('点数', m.estimate);
      fact('职责', m.responsibility);
      fact('不做什么', (m.outOfScope || []).join('；'));
      const scenarios = project.scenarios.filter((s) => s.module === m.id);
      for (const s of scenarios) relate('down', 'scenario', s.id, s.id + ' ' + s.title, s.priority);
      const taskIds = new Set(project.tasks.filter((t) => t.module === m.id).map((t) => t.id));
      for (const t of project.tasks.filter((t) => t.module === m.id)) relate('down', 'task', t.id, t.id + ' ' + t.title, STATE[t.state]?.cn || t.state);
      const contractIds = new Set();
      for (const c of project.contracts) {
        if ((c.scenarios || []).some((sid) => scenarios.some((s) => s.id === sid))) contractIds.add(c.id);
      }
      for (const cid of contractIds) {
        const c = project.contractIndex.get(cid);
        if (c) relate('down', 'contract', c.id, c.id + ' ' + (c.method || '') + ' ' + (c.path || ''), 'v' + c.version);
      }
      fact('涉及任务', taskIds.size);
    }
  } else if (kind.kind === 'scenario') {
    const s = project.scenarioIndex.get(id);
    if (!s) resolved = false;
    else {
      title = s.id + ' ' + s.title;
      fact('优先级', s.priority);
      fact('沉默场景', s.silent ? '是（容易被漏掉的路径）' : '否');
      fact('前置', s.given);
      fact('动作', s.when);
      const m = project.moduleIndex.get(s.module);
      if (m) relate('up', 'module', m.id, m.id + ' ' + m.name, m.responsibility || '');
      const acs = s.then || [];
      for (const a of acs) relate('down', 'acceptance', a.id, a.id + ' ' + a.statement, a.verifiable);
      const contracts = project.contracts.filter((c) => (c.scenarios || []).includes(s.id));
      for (const c of contracts) relate('down', 'contract', c.id, c.id + ' ' + (c.method || '') + ' ' + (c.path || ''), 'v' + c.version);
      const taskIds = new Set();
      for (const c of contracts) {
        for (const t of project.tasks.filter((x) => (x.contractIds || []).includes(c.id))) taskIds.add(t.id);
      }
      for (const tid of taskIds) {
        const t = project.taskIndex.get(tid);
        if (t) relate('down', 'task', t.id, t.id + ' ' + t.title, STATE[t.state]?.cn || t.state);
      }
      const covered = project.evidence.filter((e) => (e.accepts || []).some((aid) => acs.some((a) => a.id === aid)));
      for (const e of covered) relate('down', 'evidence', e.id, e.id + ' ' + (e.kind || ''), e.at || '');
    }
  } else if (kind.kind === 'acceptance') {
    const a = project.acceptanceIndex.get(id);
    if (!a) resolved = false;
    else {
      title = a.id + ' ' + a.statement;
      fact('优先级', a.priority);
      fact('判定方式', a.verifiable);
      const s = project.scenarioIndex.get(a.scenarioId);
      if (s) relate('up', 'scenario', s.id, s.id + ' ' + s.title, s.priority);
      const m = project.moduleIndex.get(a.moduleId);
      if (m) relate('up', 'module', m.id, m.id + ' ' + m.name, m.responsibility || '');
      const evidence = project.evidence.filter((e) => (e.accepts || []).includes(a.id));
      for (const e of evidence) relate('down', 'evidence', e.id, e.id + ' ' + (e.kind || ''), e.at || '');
      fact('证据覆盖', evidence.length ? evidence.length + ' 条' : '未覆盖');
    }
  } else if (kind.kind === 'contract') {
    const c = project.contractIndex.get(id);
    if (!c) resolved = false;
    else {
      title = c.id + ' ' + (c.method || '') + ' ' + (c.path || '');
      fact('版本', c.version);
      fact('写接口幂等', c.method && ['POST', 'PUT', 'PATCH', 'DELETE'].includes(c.method) ? (c.idempotent ? '是' : '否') : '不适用');
      fact('破坏性变更', c.breaking ? '是' : '否');
      fact('变更说明', c.breakingNote);
      for (const sid of c.scenarios || []) {
        const s = project.scenarioIndex.get(sid);
        relate('up', 'scenario', sid, sid + ' ' + (s?.title || ''), s?.priority || '');
      }
      const tasks = project.tasks.filter((t) => (t.contractIds || []).includes(c.id));
      for (const t of tasks) relate('down', 'task', t.id, t.id + ' ' + t.title, STATE[t.state]?.cn || t.state);
      fact('承载任务', tasks.length);
    }
  } else if (kind.kind === 'task') {
    const t = project.taskIndex.get(id);
    if (!t) resolved = false;
    else {
      const state = STATE[t.state] || { cn: t.state, score: 0 };
      title = t.id + ' ' + t.title;
      fact('状态', state.cn + '（score ' + state.score + '）');
      fact('点数 / 风险', t.est + ' / ' + t.risk);
      fact('写作用域', (t.scope || []).join('、'));
      fact('PR', t.pr);
      const m = project.moduleIndex.get(t.module);
      if (m) relate('up', 'module', m.id, m.id + ' ' + m.name, m.responsibility || '');
      for (const cid of t.contractIds || []) {
        const c = project.contractIndex.get(cid);
        if (c) relate('up', 'contract', c.id, c.id + ' ' + (c.method || '') + ' ' + (c.path || ''), 'v' + c.version);
      }
      for (const e of project.evidence.filter((x) => x.task === t.id)) {
        relate('down', 'evidence', e.id, e.id + ' ' + (e.kind || ''), e.at || '');
      }
      const attribution = attributeCommits(project);
      for (const r of attribution.rows.filter((x) => x.taskId === t.id && x.confidence === 1)) {
        relate('down', 'commit', r.sha, r.sha + ' ' + r.msg, r.method + ' / ' + r.confidence);
      }
    }
  } else if (kind.kind === 'evidence') {
    const e = project.evidence.find((x) => x.id === id);
    if (!e) resolved = false;
    else {
      title = e.id + ' ' + (e.kind || '证据');
      fact('类型', e.kind);
      fact('来源', e.source ? e.source.kind + ' · ' + e.source.ref : '未登记来源');
      fact('时间', e.at);
      const t = project.taskIndex.get(e.task);
      if (t) relate('up', 'task', t.id, t.id + ' ' + t.title, STATE[t.state]?.cn || t.state);
      for (const aid of e.accepts || []) {
        const a = project.acceptanceIndex.get(aid);
        if (a) relate('up', 'acceptance', a.id, a.id + ' ' + a.statement, a.verifiable);
      }
    }
  } else {
    const attribution = attributeCommits(project);
    const row = attribution.rows.find((r) => r.sha === id || r.sha.startsWith(id));
    if (!row) resolved = false;
    else {
      title = row.sha + ' ' + row.msg;
      fact('作者', row.author);
      fact('时间', row.at);
      fact('归属方式', row.method);
      fact('置信度', row.confidence);
      fact('链接人', row.linkedBy);
      fact('链接理由', row.reason);
      if (row.taskId && row.confidence === 1) {
        const t = project.taskIndex.get(row.taskId);
        if (t) relate('up', 'task', t.id, t.id + ' ' + t.title, STATE[t.state]?.cn || t.state);
      }
    }
  }

  if (!resolved) return null;
  return { id, kind: kind.kind, kindCn: kind.cn, title, facts, relations };
}
