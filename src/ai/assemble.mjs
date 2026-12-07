// 把三阶段产物组装成 Loom 的种子快照（schemaVersion:1）。
// 关键约束：这不是「拼 JSON」，而是一次自检——
//   * 节点一~三必须真的通过四关判据；
//   * 节点四必须因为「没有证据」而不通过（这是 AI 初稿的诚实状态）；
//   * 引用完整性必须干净（checkReferences 为空）。
// 任何一条不满足就抛 AiError，绝不把半成品写进项目。

import { createHash } from 'node:crypto';
import { makeProject, checkReferences } from '../spec/model.mjs';
import { buildReport } from '../report.mjs';
import { AiError } from './errors.mjs';
import { validateNode1, validateNode2, validateNode3, nowIso } from './validate.mjs';

/** URL 安全的项目 slug；中文名无法直出 ASCII，用短哈希兜底，保证 id 稳定且可进路径。 */
export function projectSlug(name) {
  const raw = String(name == null ? '' : name).trim();
  const ascii = raw
    .normalize('NFKD')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 48);
  if (ascii) return ascii;
  const hash = createHash('sha1').update(raw, 'utf8').digest('hex').slice(0, 6);
  return 'p' + hash;
}

export function projectId(name) {
  return 'prj_' + projectSlug(name);
}

function invalid(stage, result) {
  return new AiError(422, stage + ' 数据不合法，无法组装项目', {
    code: 'AI_' + stage.toUpperCase() + '_INVALID',
    stage,
    errors: result.errors.slice(0, 50),
  });
}

function selfCheckFailure(code, message, detail) {
  return new AiError(500, message, { code, ...detail });
}

/**
 * @param {{idea?: string, name: string, node1: object, node2: object, node3: object}} input
 * @returns 完整的 seed（含 node4 空数组）
 */
export function assembleProject(input = {}) {
  const src = input && typeof input === 'object' ? input : {};
  const name = typeof src.name === 'string' ? src.name.trim() : '';
  if (!name) {
    throw new AiError(400, 'assembleProject 需要项目名 name', { code: 'AI_NAME_REQUIRED', field: 'name' });
  }

  const idea = typeof src.idea === 'string' ? src.idea.trim() : '';
  const now = nowIso();

  const v1 = validateNode1(src.node1, { idea, now });
  if (v1.errors.length) throw invalid('node1', v1);
  const v2 = validateNode2(src.node2, v1.node, { now });
  if (v2.errors.length) throw invalid('node2', v2);
  const v3 = validateNode3(src.node3, v1.node, v2.node, { now });
  if (v3.errors.length) throw invalid('node3', v3);

  const seed = {
    schemaVersion: 1,
    project: {
      id: projectId(name),
      name,
      release: v1.node.mvpSlice.version || 'v0.1',
      generatedAt: now,
      note: 'AI 初稿，未经人工签字：节点一~三结构自检通过；节点二场景为 AI 提案（status=pending），等待人工逐条采纳/不采纳；节点四尚无证据。',
    },
    node1: v1.node,
    node2: v2.node,
    node3: v3.node,
    // 节点四是 AI 不可能伪造的部分：没有任何任务、提交、证据。
    node4: { tasks: [], commits: [], evidence: [], blockedDecisions: [], manualLinks: [] },
  };

  // 第一层自检：引用完整性（悬空 ID 会让影响面分析算错，必须在落库前拦住）。
  const project = makeProject(seed);
  const integrity = checkReferences(project);
  if (integrity.length) {
    throw selfCheckFailure('AI_INTEGRITY', '组装后的规格图谱存在悬空引用', { errors: integrity });
  }

  // 第二层自检：跑真正的报告引擎，确认节点一~三 ok、节点四 not ok。
  // 例外：AI 产出的 node2 场景全部是 pending 提案时，N2-5「AI 提案都有人决策」本来就该由人来关闭，
  // 组装阶段只要求 N2-1~N2-4 结构/判据通过，不把「等决策」误判成生成失败。
  const report = buildReport(seed);
  const allPendingProposals = seed.node2.scenarios.length > 0 &&
    seed.node2.scenarios.every((s) => s.status === 'pending');
  const allowedPendingGates = allPendingProposals ? new Set(['N2-5']) : new Set();
  const badNodes = report.stages
    .slice(0, 3)
    .map((s) => {
      const allowed = s.key === 'node2' ? allowedPendingGates : new Set();
      const failed = s.failed.filter((id) => !allowed.has(id));
      return {
        node: s.key,
        failed,
        checks: s.checks
          .filter((c) => !c.passed && !allowed.has(c.id))
          .map((c) => ({ id: c.id, detail: c.detail, offenders: c.offenders })),
      };
    })
    .filter((s) => s.failed.length > 0);
  if (badNodes.length) {
    throw selfCheckFailure('AI_SELF_CHECK_NODE123', '组装后的项目未通过节点一~三判据自检', { nodes: badNodes });
  }

  const node4 = report.stages[3];
  if (node4.ok) {
    throw selfCheckFailure('AI_SELF_CHECK_NODE4_PASS', '自检异常：AI 初稿没有任何证据，节点四不应通过', {
      checks: node4.checks.map((c) => ({ id: c.id, passed: c.passed, detail: c.detail })),
    });
  }
  if (!node4.failed.includes('N4-1')) {
    throw selfCheckFailure('AI_SELF_CHECK_NODE4_REASON', '自检异常：节点四的失败原因不是 N4-1（缺证据）', {
      failed: node4.failed,
    });
  }

  return seed;
}
