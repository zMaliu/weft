// 逐阶段精修：在「当前修改版」上改，而不是重新生成。
//
// 与 generateNodeX 的区别：
//   * 上游阶段一律取基准版 seed（保证当前阶段不把上游改脏）；
//   * 当前阶段以 draft 为起点，prompt 明确「保留有效 ID、只补缺/修含糊」；
//   * node4 只精修 tasks，commits/evidence/blockedDecisions/manualLinks 由系统原样保留；
//   * 返回的 draft 必须能通过该关判据（node4 只要求结构合法，N4 判据依赖证据）。
//
// 失败语义与生成层一致：校验不过先带具体错误重试一次，仍不过抛 AiError(422)。

import { AiError } from './errors.mjs';
import { buildRefineMessages } from './prompts.mjs';
import { generateValidated } from './run.mjs';
import {
  normalizeNode1,
  normalizeNode2,
  normalizeNode3,
  normalizeNode4,
  validateNode1,
  validateNode2,
  validateNode3,
  validateNode4,
} from './validate.mjs';

const NODES = new Set(['node1', 'node2', 'node3', 'node4']);

const isObj = (v) => Boolean(v) && typeof v === 'object' && !Array.isArray(v);
const str = (v) => (typeof v === 'string' ? v.trim() : '');
const arr = (v) => (Array.isArray(v) ? v : []);

function upstreamInvalid(stage, result) {
  return new AiError(422, '基准版 ' + stage + ' 不合法，无法据此精修', {
    code: 'AI_UPSTREAM_INVALID',
    upstream: stage,
    errors: result.errors.slice(0, 50),
  });
}

/** node4 的事实数组以 draft 为准（缺省回落到基准版），只有 tasks 交给 AI。 */
function mergeNode4(seedNode4, draft) {
  const base = isObj(seedNode4) ? seedNode4 : {};
  const current = isObj(draft) ? draft : {};
  return {
    tasks: Array.isArray(current.tasks) ? current.tasks : base.tasks,
    commits: Array.isArray(current.commits) ? current.commits : base.commits,
    evidence: Array.isArray(current.evidence) ? current.evidence : base.evidence,
    blockedDecisions: Array.isArray(current.blockedDecisions) ? current.blockedDecisions : base.blockedDecisions,
    manualLinks: Array.isArray(current.manualLinks) ? current.manualLinks : base.manualLinks,
  };
}

/**
 * @param {{node: 'node1'|'node2'|'node3'|'node4', idea?: string, seed: object, draft: object, instruction?: string}} input
 * @returns {Promise<{draft: object, usage: {promptTokens:number,completionTokens:number,totalTokens:number}, model: string}>}
 */
export async function refineStage(input = {}) {
  const src = isObj(input) ? input : {};
  const node = str(src.node);
  if (!NODES.has(node)) {
    throw new AiError(400, 'refineStage 的 node 必须是 node1 / node2 / node3 / node4', {
      code: 'AI_NODE_INVALID',
      field: 'node',
      value: node,
    });
  }
  if (!isObj(src.seed)) {
    throw new AiError(400, 'refineStage 需要 seed（项目基准版快照）', { code: 'AI_SEED_REQUIRED', field: 'seed' });
  }
  if (!isObj(src.draft)) {
    throw new AiError(400, 'refineStage 需要 draft（当前阶段的修改版对象）', { code: 'AI_DRAFT_REQUIRED', field: 'draft' });
  }

  const seed = src.seed;
  const draft = src.draft;
  const idea = str(src.idea) || str(seed.node1 && seed.node1.idea);
  const instruction = str(src.instruction);

  let upstream;
  let draftCtx;
  let validate;

  if (node === 'node1') {
    upstream = { node1: normalizeNode1(seed.node1 || {}, { idea }) };
    draftCtx = normalizeNode1(draft, { idea });
    validate = (raw) => validateNode1(raw, { idea });
  } else if (node === 'node2') {
    const v1 = validateNode1(seed.node1, { idea });
    if (v1.errors.length) throw upstreamInvalid('node1', v1);
    upstream = { node1: v1.node };
    draftCtx = normalizeNode2(draft, v1.node);
    // 精修产出的是「新一批提案」：origin/rationale/questions 必填，status 一律重置为 pending。
    validate = (raw) => {
      const result = validateNode2(raw, v1.node, { requireProposalFields: true, requireQuestions: true, requireAiScenarios: true });
      if (result.errors.length === 0) {
        result.node.scenarios = result.node.scenarios.map((s) => ({ ...s, status: 'pending' }));
      }
      return result;
    };
  } else if (node === 'node3') {
    const v1 = validateNode1(seed.node1, { idea });
    if (v1.errors.length) throw upstreamInvalid('node1', v1);
    const v2 = validateNode2(seed.node2, v1.node);
    if (v2.errors.length) throw upstreamInvalid('node2', v2);
    upstream = { node1: v1.node, node2: v2.node };
    draftCtx = normalizeNode3(draft);
    validate = (raw) => validateNode3(raw, v1.node, v2.node);
  } else {
    const v1 = validateNode1(seed.node1, { idea });
    if (v1.errors.length) throw upstreamInvalid('node1', v1);
    const v2 = validateNode2(seed.node2, v1.node);
    if (v2.errors.length) throw upstreamInvalid('node2', v2);
    const v3 = validateNode3(seed.node3, v1.node, v2.node);
    if (v3.errors.length) throw upstreamInvalid('node3', v3);
    upstream = { node1: v1.node, node2: v2.node, node3: v3.node };
    const base4 = normalizeNode4(mergeNode4(seed.node4, draft));
    draftCtx = base4;
    // AI 只输出 tasks；事实数组一律沿用 base4，保证「原样保留」不是靠模型自觉。
    validate = (raw) => {
      const candidate = {
        tasks: arr(raw && raw.tasks),
        commits: base4.commits,
        evidence: base4.evidence,
        blockedDecisions: base4.blockedDecisions,
        manualLinks: base4.manualLinks,
      };
      return validateNode4(candidate, v1.node, v3.node);
    };
  }

  const messages = buildRefineMessages({ node, idea, instruction, draft: draftCtx, upstream });
  const { value, usage, model } = await generateValidated({ stage: 'refine:' + node, messages, validate });
  return { draft: value, usage, model };
}
