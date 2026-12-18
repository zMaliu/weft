// 生成/精修共用的「调用 DeepSeek → 解析 → 校验 → 带错误重试一次」循环。
// 单独拆出来，保证 generateNodeX 与 refineStage 的重试语义完全一致：
//   * JSON 不合法或未通过校验 → 把具体错误塞回对话，重试一次；
//   * 仍不合法 → AiError(422)，detail 带 errors/attempts；
//   * 网络/超时/未配置不在这里重试（chat 直接抛 502/504/503）。

import { AiError } from './errors.mjs';
import { chat, parseJsonObject, deepseekConfig, emptyUsage, addUsage } from './client.mjs';
import { retryMessages } from './prompts.mjs';

export const MAX_ATTEMPTS = 2;

export async function generateValidated({ stage, messages, validate, signal }) {
  let msgs = messages;
  const usage = emptyUsage();
  let lastErrors = [];
  const source=stage==='v2:reviewCode'?'review':stage==='v2:implementTask'||stage==='v2:generateScaffold'?'code':'generation';

  for (let attempt = 1; attempt <= MAX_ATTEMPTS; attempt++) {
    signal?.throwIfAborted();
    const res = await chat({ messages: msgs, signal,source });
    signal?.throwIfAborted();
    addUsage(usage, res.usage);

    let parsed;
    try {
      parsed = parseJsonObject(res.content);
    } catch (err) {
      if (!(err instanceof AiError) || err.code !== 'AI_BAD_JSON') throw err;
      lastErrors = [err.message];
      if (attempt >= MAX_ATTEMPTS) {
        throw new AiError(422, 'AI 输出两次都不是合法 JSON（已重试一次）', {
          code: 'AI_BAD_JSON',
          stage,
          attempts: attempt,
          errors: lastErrors,
        });
      }
      msgs = retryMessages({ messages: msgs, content: res.content, errors: lastErrors });
      continue;
    }

    const result = validate(parsed);
    if (result.errors.length === 0) {
      return { value: result.node, usage: { ...usage }, model: res.model || deepseekConfig().model };
    }

    lastErrors = result.errors;
    if (attempt >= MAX_ATTEMPTS) {
      throw new AiError(422, 'AI 输出未通过校验（已带错误重试一次）', {
        code: 'AI_VALIDATION',
        stage,
        attempts: attempt,
        errors: lastErrors.slice(0, 50),
      });
    }
    msgs = retryMessages({ messages: msgs, content: res.content, errors: lastErrors });
  }

  throw new AiError(422, 'AI 输出不合法', { code: 'AI_VALIDATION', stage, errors: lastErrors });
}
