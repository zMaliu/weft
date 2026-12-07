#!/usr/bin/env node
// loom —— 规格驱动开发的命令行入口。
// 设计原则：不打开浏览器也能完整工作；CI 里能当门禁用（check 的退出码）。

import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { dirname, join } from 'node:path';
import { buildReport } from './src/report.mjs';
import { makeProject } from './src/spec/model.mjs';
import { traceEntity } from './src/trace.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
const SEED = process.env.LOOM_SEED || join(HERE, 'data/seed-linli.json');

const C = {
  reset: '\u001b[0m', dim: '\u001b[2m', bold: '\u001b[1m',
  green: '\u001b[32m', red: '\u001b[31m', yellow: '\u001b[33m',
  blue: '\u001b[34m', cyan: '\u001b[36m', magenta: '\u001b[35m',
};
const c = (code, s) => code + s + C.reset;
const line = (n = 62) => c(C.dim, '─'.repeat(n));

function header(title, sub) {
  console.log('');
  console.log(c(C.bold, title) + (sub ? c(C.dim, '  ' + sub) : ''));
  console.log(line());
}

function stageIcon(ok) {
  return ok ? c(C.green, '[通过]') : c(C.red, '[未过]');
}

export async function loadReport(seedPath = SEED) {
  const seed = JSON.parse(await readFile(seedPath, 'utf8'));
  return buildReport(seed);
}

async function loadSeed(seedPath = SEED) {
  return JSON.parse(await readFile(seedPath, 'utf8'));
}

function cmdReport(r) {
  const p = r.project;
  console.log('');
  console.log(c(C.bold, '经纬 Loom') + c(C.dim, '  ·  四关判据报告'));
  console.log(c(C.dim, p.id + ' / ' + p.name + ' / ' + p.release + ' / ' + p.generatedAt));
  console.log(line(72));

  for (const s of r.stages) {
    console.log('');
    console.log(
      c(C.bold, '节点' + s.order + ' · ' + s.name) + '  ' + stageIcon(s.ok) +
      c(C.dim, '   ' + s.passed + '/' + s.total + ' 条判据')
    );
    console.log(c(C.dim, '  问：' + s.question));
    console.log(c(C.dim, '  入口：' + s.input + '  →  产出：' + s.output + '  →  交接：' + s.handoff));
    for (const ck of s.checks) {
      const mark = ck.passed ? c(C.green, '  ✓') : c(C.red, '  ✗');
      console.log(mark + ' ' + c(C.dim, ck.id) + ' ' + ck.title + (ck.passed ? '' : c(C.red, '  → ' + ck.detail)));
      if (!ck.passed && ck.offenders.length) {
        console.log(c(C.dim, '        涉及：' + ck.offenders.join(', ')));
      }
    }
  }

  const pr = r.progress.headline;
  console.log('');
  console.log(line(72));
  console.log(c(C.bold, '项目当前停在：') + (r.currentNode ? c(C.yellow, r.currentNodeName) : c(C.green, r.currentNodeName)));
  console.log('');
  console.log(c(C.bold, '进度三口径（必须一起读）'));
  console.log('  数任务          ' + c(C.dim, pad(pr.naiveTaskPct + '%')));
  console.log('  完全完成工作量  ' + c(C.dim, pad(pr.completedWeightPct + '%')));
  console.log('  加权进度        ' + c(C.cyan, pad(pr.weightedPct + '%')));
  console.log(c(C.dim, '  ' + pr.reading));
  console.log('');
  console.log(c(C.bold, 'Git 归因') + '  ' + c(C.cyan, (r.attribution.rate * 100).toFixed(1) + '%') +
    c(C.dim, '（' + r.attribution.attributed + '/' + r.attribution.total + '，孤儿 ' + r.attribution.orphaned + ' 个）'));
  if (r.attribution.orphans.length) {
    for (const o of r.attribution.orphans) console.log(c(C.yellow, '  ! ' + o.sha + ' ' + o.msg + '  (' + o.reason + ')'));
  }
  console.log('');
  console.log(c(C.bold, '风险雷达') + c(C.dim, '  ' + r.risks.length + ' 条'));
  for (const x of r.risks) {
    console.log('  ' + c(C.magenta, '[' + x.type + ']') + ' ' + x.subject);
    console.log(c(C.dim, '     ' + x.detail));
  }
  console.log('');
  console.log(c(C.bold, '图谱完整性') + '  ' + (r.integrity.ok ? c(C.green, '通过') : c(C.red, r.integrity.errors.length + ' 条悬空引用')));
  for (const e of r.integrity.errors) console.log(c(C.red, '  ! ' + e));
  console.log('');
  console.log(line(72));
  console.log(c(C.dim, '下一步：node cli.mjs check 用退出码当门禁；node cli.mjs serve 打开控制台'));
  console.log('');
}

function pad(s) { return String(s).padEnd(8, ' '); }

function cmdCheck(r) {
  const failed = [];
  for (const s of r.stages) {
    for (const ck of s.checks) if (!ck.passed) failed.push(s.name + ' / ' + ck.id + ' ' + ck.title);
  }
  if (!r.integrity.ok) {
    console.log(c(C.red, 'FAIL') + ' 图谱完整性未通过（悬空引用 ' + r.integrity.errors.length + ' 条）：');
    for (const e of r.integrity.errors) console.log('  - ' + e);
  }
  if (failed.length === 0 && r.integrity.ok) {
    console.log(c(C.green, 'PASS') + ' 四关判据全部通过，可进入交付。');
    return 0;
  }
  if (failed.length) {
    console.log(c(C.red, 'FAIL') + ' ' + failed.length + ' 条判据未通过：');
    for (const f of failed) console.log('  - ' + f);
  }
  return 1;
}

function cmdTrace(seed, id) {
  if (!id) {
    console.log('用法：node cli.mjs trace <MOD-… | SC-… | AC-… | API-… | T-… | EV-… | sha>');
    return 1;
  }
  const entity = traceEntity(makeProject(seed), id);
  if (!entity) {
    console.log(c(C.red, '未找到 ' + id));
    return 1;
  }
  console.log('');
  console.log(c(C.bold, entity.kindCn + '  ' + entity.title));
  console.log(line(72));
  for (const f of entity.facts) console.log('  ' + f.k.padEnd(10, ' ') + ' ' + f.v);
  const up = entity.relations.filter((x) => x.dir === 'up');
  const down = entity.relations.filter((x) => x.dir === 'down');
  if (up.length) {
    console.log('');
    console.log(c(C.dim, '  向上：为什么存在'));
    for (const x of up) console.log('    ↑ ' + c(C.dim, x.id) + ' ' + x.title + (x.detail ? c(C.dim, '  · ' + x.detail) : ''));
  }
  if (down.length) {
    console.log('');
    console.log(c(C.dim, '  向下：影响到谁'));
    for (const x of down) console.log('    ↓ ' + c(C.dim, x.id) + ' ' + x.title + (x.detail ? c(C.dim, '  · ' + x.detail) : ''));
  }
  console.log('');
  return 0;
}

function cmdNode(r, n) {
  const s = r.stages.find((x) => x.order === Number(n));
  if (!s) { console.log('用法：node cli.mjs node 1|2|3|4'); return 1; }
  header('节点' + s.order + ' · ' + s.name + '  ' + s.en, stageIcon(s.ok));
  console.log(c(C.dim, '核心问题：') + s.question);
  console.log(c(C.dim, '入口    ：') + s.input);
  console.log(c(C.dim, '动作    ：') + s.action);
  console.log(c(C.dim, '产出    ：') + s.output);
  console.log(c(C.dim, '交接物  ：') + s.handoff);
  console.log(c(C.dim, '谁做主  ：') + s.owner);
  console.log('');
  for (const ck of s.checks) {
    console.log((ck.passed ? c(C.green, '✓ ') : c(C.red, '✗ ')) + c(C.dim, ck.id + ' ') + ck.title);
    console.log(c(C.dim, '    ' + ck.detail + (ck.offenders.length ? '  |  ' + ck.offenders.join(', ') : '')));
  }
  console.log('');
  return 0;
}

async function main() {
  const [cmd, arg] = process.argv.slice(2);
  const r = await loadReport();
  if (!cmd || cmd === 'report') { cmdReport(r); return 0; }
  if (cmd === 'check') return cmdCheck(r);
  if (cmd === 'gate') { cmdReport(r); return r.stages.every((s) => s.ok) ? 0 : 1; }
  if (cmd === 'trace') return cmdTrace(await loadSeed(), arg);
  if (cmd === 'node') return cmdNode(r, arg);
  if (cmd === 'serve') {
    process.env.PORT = process.env.PORT || '3410';
    const { startServer } = await import('./server/index.mjs');
    startServer();
    return null;
  }
  console.log('用法：');
  console.log('  node cli.mjs report        四关判据 + 进度 + 归因 + 风险');
  console.log('  node cli.mjs check         只输出是否通过（退出码 0/1，可做 CI 门禁）');
  console.log('  node cli.mjs node 2        看单关详情');
  console.log('  node cli.mjs trace T-106   追溯任意实体（MOD/SC/AC/API/T/EV/sha）');
  console.log('  node cli.mjs serve         启动本地控制台（127.0.0.1:3410）');
  return 1;
}

const code = await main();
if (code !== null) process.exit(code);
