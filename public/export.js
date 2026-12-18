// 把项目导出成一份能直接交给开发/评审的 Markdown。
// 只读现有数据，不改动服务端；字段缺失就跳过，不输出空标题。
import { stepMeta } from './lib.js';

const STATUS_LABEL = { todo: '待办', doing: '进行中', blocked: '阻塞', done: '完成' };
const SUMMARY_FIELDS = [
  ['users', '用户'],
  ['goal', '目标'],
  ['inScope', '范围内'],
  ['outOfScope', '不做什么'],
  ['constraints', '约束'],
  ['success', '成功标准'],
];

function list(value) {
  if (Array.isArray(value)) return value.map((v) => String(v == null ? '' : v).trim()).filter(Boolean);
  const text = String(value == null ? '' : value).trim();
  return text ? [text] : [];
}

function bullets(value, indent = '') {
  const items = list(value);
  return items.length ? items.map((v) => indent + '- ' + v).join('\n') : '';
}

function table(headers, rows) {
  const body = rows.filter((row) => row.some((cell) => String(cell || '').trim()));
  if (!body.length) return '';
  return [
    '| ' + headers.join(' | ') + ' |',
    '| ' + headers.map(() => '---').join(' | ') + ' |',
    ...body.map((row) => '| ' + row.map((cell) => String(cell == null ? '' : cell).replace(/\|/g, '\\|').replace(/\n/g, ' ')).join(' | ') + ' |'),
  ].join('\n');
}

export function projectMarkdown(data) {
  if (!data || !data.project) return '';
  const { project, clarify = {}, framework = {}, architecture = {}, team = {}, scenarios = [], techConstraints } = data;
  const out = ['# ' + (project.name || '未命名项目')];
  const meta = [];
  if (project.step) meta.push('当前步骤：' + stepMeta(project.step).label);
  if (data.github && data.github.fullName) meta.push('GitHub：' + data.github.fullName);
  if (project.localPath) meta.push('本地目录：' + project.localPath);
  if (meta.length) out.push('', meta.join(' · '));
  if (project.idea) out.push('', '> ' + String(project.idea).replace(/\n+/g, '\n> '));

  const summary = clarify.summary;
  if (summary) {
    out.push('', '## 需求画像');
    for (const [key, label] of SUMMARY_FIELDS) {
      const text = bullets(summary[key]);
      if (text) out.push('', '**' + label + '**', '', text);
    }
  }

  const modules = Array.isArray(framework.modules) ? framework.modules : [];
  if (modules.length) {
    out.push('', '## 模块');
    out.push('', table(['模块', '职责', '不做什么', 'AI 职责'],
      modules.map((m) => [m.name, m.responsibility, list(m.outOfScope).join('；'), m.aiRole])));
  }

  const tech = Array.isArray(framework.tech) ? framework.tech : [];
  if (tech.length) {
    out.push('', '## 技术选型');
    out.push('', bullets(tech.map((t) => t.name + (t.why ? '：' + t.why : ''))));
  }

  const interfaces = Array.isArray(framework.interfaces) ? framework.interfaces : [];
  if (interfaces.length) {
    out.push('', '## 接口');
    out.push('', table(['方法', '路径', '名称', '请求', '返回'],
      interfaces.map((i) => [i.method, i.path, i.name, i.request, i.response])));
  }

  if (Array.isArray(scenarios) && scenarios.length) {
    out.push('', '## 场景');
    out.push('', table(['场景', '说明', '模块', '优先级'],
      scenarios.map((s) => [s.title, s.description, s.module, s.priority])));
  }

  const tasks = Array.isArray(framework.tasks) ? framework.tasks : [];
  if (tasks.length) {
    out.push('', '## 任务');
    out.push('', table(['任务', '模块', '状态', '负责人', '分支', '点数'],
      tasks.map((t) => [t.title, t.module, STATUS_LABEL[t.status] || t.status, t.assignee, t.branch, t.estimate])));
  }

  const layers = Array.isArray(architecture.layers) ? architecture.layers : [];
  const folders = Array.isArray(architecture.folders) ? architecture.folders : [];
  const decisions = Array.isArray(architecture.decisions) ? architecture.decisions : [];
  if (layers.length || folders.length || decisions.length) {
    out.push('', '## 架构');
    if (layers.length) {
      out.push('', '### 分层', '');
      out.push(table(['层', '职责', '目录'], layers.map((l) => [l.name, l.responsibility, l.folder])));
    }
    if (folders.length) {
      out.push('', '### 目录', '');
      out.push(table(['路径', '说明'], folders.map((f) => [f.path, f.note || f.description])));
    }
    if (decisions.length) {
      out.push('', '### 关键决策', '');
      out.push(bullets(decisions.map((d) => (d.title || d.name) + (d.choice || d.decision ? '：' + (d.choice || d.decision) : ''))));
    }
  }

  const members = Array.isArray(team.members) ? team.members : [];
  if (members.length || team.description || team.owner || team.reviewer) {
    out.push('', '## 团队');
    if (team.description) out.push('', team.description);
    if (team.owner) out.push('', '- 项目负责人：' + team.owner);
    if (team.reviewer) out.push('- 人工复核员：' + team.reviewer);
    if (members.length) {
      out.push('', table(['成员', '角色', '擅长模块'],
        members.map((m) => [m.name, m.role, list(m.modules).join('、')])));
    }
  }

  if (techConstraints) out.push('', '## 技术约束', '', String(techConstraints));

  out.push('', '---', '', '由 织序 Weft 导出 · ' + new Date().toLocaleString('zh-CN'));
  return out.join('\n') + '\n';
}
