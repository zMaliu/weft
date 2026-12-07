// AI 层的唯一错误类型：所有失败都带 HTTP 语义的 status 和可供服务器/前端展示的 detail。
// 设计约束：错误对象里永远不出现凭据（key 只在 client.mjs 里读取一次，不进任何 message/detail）。

export class AiError extends Error {
  /**
   * @param {number} status 建议回给客户端的 HTTP 状态码（400/422/502/503/504/500）
   * @param {string} message 面向人的一句话
   * @param {object|array|null} detail 结构化细节（校验错误列表、上游状态、失败判据等）
   * @param {string} [code] 机器可读错误码，默认从 detail.code 读取
   */
  constructor(status, message, detail = null, code) {
    super(message);
    this.name = 'AiError';
    this.status = status;
    this.detail = detail;
    this.code = code || (detail && typeof detail === 'object' && !Array.isArray(detail) && detail.code) || 'AI_ERROR';
  }

  toJSON() {
    return { name: this.name, code: this.code, status: this.status, message: this.message, detail: this.detail };
  }
}

/** 把任意异常收敛成 AiError，避免 AiError 之外的错误穿透到 server 层。 */
export function toAiError(err, fallbackStatus = 500) {
  if (err instanceof AiError) return err;
  const message = err && err.message ? String(err.message) : String(err);
  return new AiError(fallbackStatus, message || '未知的 AI 错误', { code: 'AI_INTERNAL' });
}
