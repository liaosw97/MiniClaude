// MiniClaude/src/services/api/protocol/error-classify.ts
//
// provider 错误的语义分类。规则来源只有实测样本（tests/fixtures/provider-errors/），
// 不照抄任何单一厂商的措辞。两条硬约束：
//
// 1. **不按 statusCode 判**：同一个 403 既可能是凭据问题（x-api-key 无效），也可能
//    是「令牌无权访问该模型」——实测 keketoken 返回 `403 access_denied /
//    code=model_not_allowed`，把这种情况当鉴权失败会引导用户 /login 白跑一趟。
// 2. **不按英文措辞判**：该网关的错误文案是中英繁三语嵌套的，且同一段文本被上游
//    包装后会被截断（`upstream 400: sue. Please …`）。能稳定匹配的只有机器可读字段
//    `code`（由 shim 保留到 Anthropic 错误信封里，见
//    `src/services/api/openai-fetch-adapter.ts#toAnthropicErrorResponse`）。
//
// 反面样例（`tests/fixtures/provider-errors/keketoken__single_image.json` 等 6 个
// 样本）：1 / 2 / 10 / 50 / 150 张图片返回**完全相同**的 `400 server_error` +
// 「这次对话的内容这个模型不接受」+ `actions:[SWITCH_MODEL…]`。1 张就挂、数量增加
// 文案不变 → 这是「模型能力不接受媒体」，不是「媒体尺寸/数量超限」，因此**不得**
// 归入 `media_size`（那会让媒体恢复删掉用户图片后重试，比不恢复更糟）。

export type ProviderErrorKind =
  /** 令牌/账号对该模型没有权限，换模型或开通即可，与凭据本身无关 */
  | 'model_not_allowed'
  /** 上下文超长（真正的 PTL，可以走压缩/裁剪） */
  | 'context_length'
  /** 媒体尺寸/页数超限（剥离媒体后重试有救） */
  | 'media_size'
  /** 其他：包括「模型不接受媒体」这类不可区分的能力拒绝 */
  | 'other'

export interface ProviderErrorInput {
  /**
   * 上游机器可读错误码（`body.error.code` / OpenAI SDK `error.code`）。
   * 大小写不敏感；缺失或非字符串时忽略。
   */
  code?: unknown
  /** 错误文案，可能已被上游包装/截断，只用于兜底匹配 */
  message: string
}

function normalizedCode(code: unknown): string | undefined {
  return typeof code === 'string' && code.trim()
    ? code.trim().toLowerCase()
    : undefined
}

/**
 * Anthropic 侧媒体尺寸措辞。这些串由 Anthropic API 产生，并由
 * `src/services/api/errors.ts#getAssistantMessageFromError` 的对应分支写入
 * `errorDetails`；扩表前必须先在 `tests/fixtures/provider-errors/` 里采到真实样本。
 */
function matchesAnthropicMediaSize(message: string): boolean {
  return (
    (message.includes('image exceeds') && message.includes('maximum')) ||
    (message.includes('image dimensions exceed') &&
      message.includes('many-image')) ||
    /maximum of \d+ PDF pages/.test(message)
  )
}

export function classifyProviderError({
  code,
  message,
}: ProviderErrorInput): ProviderErrorKind {
  const normalized = normalizedCode(code)

  if (normalized === 'model_not_allowed') return 'model_not_allowed'

  if (normalized === 'context_length_exceeded') return 'context_length'
  if (/prompt is too long/i.test(message)) return 'context_length'

  if (matchesAnthropicMediaSize(message)) return 'media_size'

  return 'other'
}
