// AI 生成层的唯一对接口。
// server 只从 process.env 读凭据（不传 key、不打印 key），只消费本文件导出的函数。
//
// 三阶段生成与逐阶段精修：
//   generateNode1(idea)               → 节点一：模块树 / ADR / 澄清 / MVP 切片
//   generateNode2(idea, node1)        → 节点二：场景 / 可判定验收标准
//   generateNode3(idea, node1, node2) → 节点三：契约
//   refineStage({node, idea, seed, draft, instruction}) → 在当前修改版上精修某一关
//   assembleProject(...)              → 组装 seed 并自检（节点一~三 ok，节点四 not ok）
//
// 失败语义：所有错误都是 AiError，带 status 与 detail；校验失败会先「带着错误重试一次」，
// 仍不合法才抛 422。网络/超时/未配置不重试，直接抛 502/504/503。

import { AiError } from './errors.mjs';
import { AI_DEFAULT_MODEL, deepseekConfig } from './client.mjs';
import { buildNode1Messages, buildNode2Messages, buildNode3Messages } from './prompts.mjs';
import { validateNode1, validateNode2, validateNode3 } from './validate.mjs';
import { generateValidated } from './run.mjs';
import { assembleProject } from './assemble.mjs';
import { refineStage } from './refine.mjs';

export { AiError, assembleProject, refineStage };

/** 导入时快照的模型名，便于报告/日志展示；真正发请求时以 aiStatus().model 为准。 */
export const AI_MODEL = String(process.env.DEEPSEEK_MODEL || AI_DEFAULT_MODEL).trim() || AI_DEFAULT_MODEL;

export function aiStatus() {
  const cfg = deepseekConfig();
  return { configured: cfg.configured, model: cfg.model, base: cfg.base };
}

function requireIdea(idea, caller) {
  const text = typeof idea === 'string' ? idea.trim() : '';
  if (!text) {
    throw new AiError(400, caller + ' 需要非空的 idea', { code: 'AI_IDEA_REQUIRED', field: 'idea' });
  }
  return text;
}

function invalidUpstream(stage, result) {
  return new AiError(422, stage + ' 数据不合法，不能继续生成', {
    code: 'AI_' + stage.toUpperCase() + '_INVALID',
    stage,
    errors: result.errors.slice(0, 50),
  });
}

export async function generateNode1({ idea } = {}) {
  const text = requireIdea(idea, 'generateNode1');
  const { value, usage, model } = await generateValidated({
    stage: 'node1',
    messages: buildNode1Messages({ idea: text }),
    validate: (raw) => validateNode1(raw, { idea: text }),
  });
  return { node1: value, usage, model };
}

export async function generateNode2({ idea, node1 } = {}) {
  const text = requireIdea(idea, 'generateNode2');
  const pre = validateNode1(node1, { idea: text });
  if (pre.errors.length) throw invalidUpstream('node1', pre);

  const { value, usage, model } = await generateValidated({
    stage: 'node2',
    messages: buildNode2Messages({ idea: text, node1: pre.node }),
    // AI 产出的是「提案」：必须带 origin/rationale/questions，且一律 status=pending 等人决策。
    validate: (raw) => {
      const result = validateNode2(raw, pre.node, { requireProposalFields: true, requireQuestions: true, requireAiScenarios: true });
      if (result.errors.length === 0) {
        result.node.scenarios = result.node.scenarios.map((s) => ({ ...s, status: 'pending' }));
      }
      return result;
    },
  });
  return { node2: value, usage, model };
}

export async function generateNode3({ idea, node1, node2 } = {}) {
  const text = requireIdea(idea, 'generateNode3');
  const pre1 = validateNode1(node1, { idea: text });
  if (pre1.errors.length) throw invalidUpstream('node1', pre1);
  const pre2 = validateNode2(node2, pre1.node);
  if (pre2.errors.length) throw invalidUpstream('node2', pre2);

  const { value, usage, model } = await generateValidated({
    stage: 'node3',
    messages: buildNode3Messages({ idea: text, node1: pre1.node, node2: pre2.node }),
    validate: (raw) => validateNode3(raw, pre1.node, pre2.node),
  });
  return { node3: value, usage, model };
}
