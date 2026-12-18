// DeepSeek 客户端：零依赖，只用 Node 内置 fetch。
// 三件事只在这里做：读环境变量、发一次 HTTP 请求、把响应/异常翻译成 AiError。
// 不重试网络错误——重试语义属于生成层（校验失败才重试），网络层的重试留给调用方决定。

import { AiError } from './errors.mjs';
import { meteredModel } from './meter.mjs';

export const AI_TIMEOUT_MS = 180000;
export const AI_MAX_TOKENS = 8000;
export const AI_TEMPERATURE = 0.35;
export const AI_DEFAULT_BASE = 'https://api.deepseek.com';
export const AI_DEFAULT_MODEL = 'deepseek-chat';

/** 每次调用都重新读 process.env：服务端可以在启动后再注入，aiStatus 也不会读到过期值。 */
export function deepseekConfig() {
  const key = String(process.env.DEEPSEEK_API_KEY || '').trim();
  const base = String(process.env.DEEPSEEK_BASE || AI_DEFAULT_BASE).trim().replace(/\/+$/, '') || AI_DEFAULT_BASE;
  const model = String(process.env.DEEPSEEK_MODEL || AI_DEFAULT_MODEL).trim() || AI_DEFAULT_MODEL;
  return { configured: key.length > 0, key, base, model };
}

export function emptyUsage() {
  return { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
}

/** DeepSeek 的 usage 是 snake_case；对外统一成 camelCase，server 不用关心上游格式。 */
export function normalizeUsage(usage) {
  const u = usage && typeof usage === 'object' ? usage : {};
  return {
    promptTokens: Number(u.prompt_tokens) || 0,
    completionTokens: Number(u.completion_tokens) || 0,
    totalTokens: Number(u.total_tokens) || 0,
    ...(Number.isSafeInteger(u.prompt_cache_hit_tokens)&&u.prompt_cache_hit_tokens>=0&&
      Number.isSafeInteger(u.prompt_cache_miss_tokens)&&u.prompt_cache_miss_tokens>=0&&
      u.prompt_cache_hit_tokens+u.prompt_cache_miss_tokens===u.prompt_tokens?{cachedTokens:u.prompt_cache_hit_tokens}:{}),
  };
}

/** 重试时把两次请求的 token 累加，server 看到的 usage 才是真实成本。兼容 snake_case 与 camelCase。 */
export function addUsage(total, usage) {
  const u = usage && typeof usage === 'object' ? usage : {};
  const pick = (camel, snake) => Number(u[camel] != null ? u[camel] : u[snake]) || 0;
  total.promptTokens += pick('promptTokens', 'prompt_tokens');
  total.completionTokens += pick('completionTokens', 'completion_tokens');
  total.totalTokens += pick('totalTokens', 'total_tokens');
  return total;
}

/**
 * 严格 JSON 解析：json_object 模式理论上一定合法，但上游仍可能返回围栏或前后缀。
 * 这里只做「去围栏 + 直接 JSON.parse」，不做任何容错式修补——修补会把错误藏起来。
 * 失败抛 code=AI_BAD_JSON 的 AiError，由生成层决定是否带着错误重试。
 */
export function parseJsonObject(text) {
  let s = String(text == null ? '' : text).trim();
  if (s.startsWith('```')) {
    s = s.replace(/^```(?:json)?\s*/i, '').replace(/```\s*$/, '').trim();
  }
  try {
    const value = JSON.parse(s);
    if (!value || typeof value !== 'object' || Array.isArray(value)) {
      throw new Error('顶层必须是 JSON 对象');
    }
    return value;
  } catch {
    throw new AiError(
      502,
      'AI 输出不是合法的 JSON 对象',
      { code: 'AI_BAD_JSON' }
    );
  }
}

/**
 * 发一次 chat/completions 请求。
 * @returns {Promise<{content: string, usage: object, model: string}>}
 */
export async function chat(options) {
  const cfg = deepseekConfig();
  if (!cfg.configured) {
    throw new AiError(503, 'AI 未配置：缺少 DEEPSEEK_API_KEY', {
      code: 'AI_NOT_CONFIGURED',
      configured: false,
      base: cfg.base,
      model: cfg.model,
    });
  }
  return meteredModel(report=>requestChat(options,cfg,report),{signal:options.signal,source:options.source||'generation',model:cfg.model});
}

async function requestChat({ messages, signal },cfg,report) {
  const url = cfg.base + '/chat/completions';
  const body = {
    model: cfg.model,
    messages,
    response_format: { type: 'json_object' },
    temperature: AI_TEMPERATURE,
    max_tokens: AI_MAX_TOKENS,
  };

  let res;
  try {
    res = await fetch(url, {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: 'Bearer ' + cfg.key,
      },
      body: JSON.stringify(body),
      signal: signal ? AbortSignal.any([signal, AbortSignal.timeout(AI_TIMEOUT_MS)]) : AbortSignal.timeout(AI_TIMEOUT_MS),
    });
  } catch (err) {
    if (err && (err.name === 'TimeoutError' || err.name === 'AbortError')) {
      throw new AiError(504, 'DeepSeek 请求超时（' + Math.round(AI_TIMEOUT_MS / 1000) + ' 秒）', {
        code: 'AI_TIMEOUT',
        timeoutMs: AI_TIMEOUT_MS,
      });
    }
    // 注意：message 里不拼 headers，避免把 Authorization 带进日志。
    throw new AiError(502, 'DeepSeek 网络请求失败：' + (err && err.message ? err.message : String(err)), {
      code: 'AI_NETWORK',
    });
  }

  const text = await res.text();
  if (!res.ok) {
    throw new AiError(502, 'DeepSeek 返回 HTTP ' + res.status, {
      code: 'AI_UPSTREAM_HTTP',
      upstreamStatus: res.status,
    });
  }

  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new AiError(502, 'DeepSeek 响应不是合法 JSON', {
      code: 'AI_UPSTREAM_BAD_JSON',
    });
  }

  const usage = normalizeUsage(payload.usage);
  report(usage);
  const content = payload && payload.choices && payload.choices[0] && payload.choices[0].message
    ? payload.choices[0].message.content
    : '';
  if (typeof content !== 'string' || !content.trim()) {
    throw new AiError(502, 'DeepSeek 响应缺少 choices[0].message.content', {
      code: 'AI_UPSTREAM_EMPTY',
    });
  }

  return {
    content,
    usage,
    model: (payload && payload.model) || cfg.model,
  };
}
