// MiniClaude/src/services/api/openai-fetch-adapter.ts
//
// 生产接线（docs/openai-provider-guide.md §6.2）：
// openai-adapter 的 sendStream/sendNonStreaming 此前无生产调用方——生产请求一律走
// Anthropic SDK 以 Anthropic Messages 格式 POST {ANTHROPIC_BASE_URL}/v1/messages，
// 纯 OpenAI 兼容端点（DeepSeek/Qwen 等）不实现该路径 → 真实会话 404。
//
// 本模块仿 codex-fetch-adapter（同仓库成熟模式）：在 getAnthropicClient 中，当当前
// 适配器协议为 openai-compatible 时安装为 SDK 的 fetch，把 /v1/messages 请求翻译为
// OpenAI Chat Completions，并把 OpenAI 流式/非流式响应翻译回 Anthropic Messages 格式。
// claude.ts 的重试/错误分类/流事件解析/usage/中止处理全部零改动复用（SDK 看到的是
// 标准 Anthropic 响应）。
//
// 组合规则（§6.2 四/五审）：
// - shim 完全替代 buildFetch（CCH 签名 / CLIENT_REQUEST_ID 仅 first-party 路径生效）
// - CCH 占位符（x-anthropic-billing-header: ...; cch=00000;）是 system text block，
//   toAdapterRequest 不做过滤 —— 本模块在提取 system 时显式跳过（extractSystem）
// - 错误映射只返回 HTTP status + Anthropic error envelope，SDK 的 APIError.generate
//   会按 status 自动构造 AuthenticationError/NotFoundError/RateLimitError 等子类

import type { ProtocolAdapter } from './protocol/adapter.js'
import { getCurrentAdapter } from './protocol/registry.js'
import {
  toAdapterRequest,
  unifiedToSdkStream,
  type BetaRawMessageStreamEvent,
} from './protocol/openai-to-sdk.js'
import type { AdapterRequest, UnifiedResponse } from './protocol/types.js'

// ---------------------------------------------------------------------------
// 请求体解析与翻译
// ---------------------------------------------------------------------------

async function readBody(body: BodyInit | null | undefined): Promise<string> {
  if (body == null) return '{}'
  if (typeof body === 'string') return body
  if (typeof ReadableStream !== 'undefined' && body instanceof ReadableStream) {
    return await new Response(body).text()
  }
  return String(body)
}

/**
 * 从 Anthropic body 提取 system 文本块，显式跳过 CCH 占位块
 * （x-anthropic-billing-header: cc_version=...; cch=00000;，claude.ts:1176 → buildSystemPromptBlocks 单独成块）。
 * 与 utils/api.ts:340 的既有过滤语义一致——避免未签名占位符泄漏给第三方供应商。
 */
function extractSystem(body: Record<string, unknown>): string[] {
  const raw = body.system
  if (typeof raw === 'string') return [raw]
  if (!Array.isArray(raw)) return []
  const out: string[] = []
  for (const block of raw) {
    if (!block || typeof block !== 'object') continue
    const b = block as { type?: unknown; text?: unknown }
    if (b.type !== 'text' || typeof b.text !== 'string') continue
    if (b.text.startsWith('x-anthropic-billing-header')) continue
    out.push(b.text)
  }
  return out
}

/** Anthropic body → AdapterRequest（openai-adapter 输入） */
function toAdapterInput(
  body: Record<string, unknown>,
  signal: AbortSignal | undefined,
): AdapterRequest {
  // A1/A3：body.thinking / body.output_config.{effort,format}（claude.ts 在
  // supports('thinking') 且 thinkingConfig 开启时自动下发，见 claude.ts:1380-1427）
  const outputConfig = body.output_config as { effort?: unknown; format?: unknown } | undefined
  return toAdapterRequest({
    model: typeof body.model === 'string' ? body.model : 'unknown',
    messages: Array.isArray(body.messages) ? (body.messages as never[]) : [],
    system: extractSystem(body),
    tools: Array.isArray(body.tools) ? (body.tools as never[]) : [],
    maxTokens: typeof body.max_tokens === 'number' ? body.max_tokens : 4096,
    ...(typeof body.temperature === 'number' ? { temperature: body.temperature } : {}),
    ...(body.thinking ? { thinking: toAdapterThinking(body.thinking) } : {}),
    ...(typeof outputConfig?.effort === 'string' ? { effort: outputConfig.effort } : {}),
    ...(typeof outputConfig?.format === 'string' ? { outputFormat: outputConfig.format } : {}),
    ...(body.tool_choice
      ? { toolChoice: body.tool_choice as AdapterRequest['toolChoice'] }
      : {}),
    ...(signal ? { signal } : {}),
  })
}

/** A1：body.thinking（Anthropic 形状 {type:'enabled',budget_tokens} / {type:'adaptive'}）→ AdapterRequest.thinking */
function toAdapterThinking(raw: unknown): AdapterRequest['thinking'] | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const t = raw as { type?: unknown; budget_tokens?: unknown }
  if (t.type === 'adaptive') return { type: 'adaptive' }
  if (t.type === 'enabled') {
    return {
      type: 'enabled',
      ...(typeof t.budget_tokens === 'number' ? { budgetTokens: t.budget_tokens } : {}),
    }
  }
  return undefined
}

// ---------------------------------------------------------------------------
// 响应翻译：SSE 序列化 / 非流式 JSON / 错误映射
// ---------------------------------------------------------------------------

/** BetaRawMessageStreamEvent → Anthropic SSE 行（event: X + data: {type,...}，对齐 codex-fetch-adapter） */
function sdkEventToSSE(event: BetaRawMessageStreamEvent): string {
  // 去掉 SDK 内部标记字段 event，保留 type + payload（SDK 解析用 data.type）
  const payload = { ...(event as unknown as Record<string, unknown>) }
  delete payload.event
  return `event: ${event.type}\ndata: ${JSON.stringify(payload)}\n\n`
}

/**
 * UnifiedStreamEvent 流 → Anthropic SSE Response body。
 * 中止：signal abort → controller.error(AbortError) → Anthropic SDK 的 isAbortError
 * 判定为 true → 转 APIUserAbortError（BetaMessageStream._handleError），claude.ts 走用户中止路径。
 */
function streamToAnthropicSSE(
  sdkEvents: AsyncIterable<BetaRawMessageStreamEvent>,
  signal: AbortSignal | undefined,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    async start(controller) {
      const abort = () => {
        try {
          controller.error(new DOMException('The operation was aborted.', 'AbortError'))
        } catch {
          // 流已 errored
        }
      }
      signal?.addEventListener('abort', abort, { once: true })
      try {
        for await (const event of sdkEvents) {
          try {
            controller.enqueue(encoder.encode(sdkEventToSSE(event)))
          } catch {
            // 流已 errored（用户中止）——停止消费上游
            return
          }
        }
        signal?.removeEventListener('abort', abort)
        try {
          controller.close()
        } catch {
          // 已关闭
        }
      } catch (err) {
        signal?.removeEventListener('abort', abort)
        // 用户中止：让 AbortError 自然传播（SDK 转 APIUserAbortError），不发 error SSE
        if (signal?.aborted) return
        // #3：流式中途错误不走 toAnthropicErrorResponse（响应已是 200），
        // 这里单独归一化，否则 PTL 在流式路径下仍不触发压缩。
        const streamError = err as { status?: unknown; code?: unknown }
        const message = normalizeContextLengthMessage(
          err instanceof Error ? err.message : String(err),
          {
            status: typeof streamError?.status === 'number' ? streamError.status : undefined,
            code: streamError?.code,
          },
        )
        try {
          controller.enqueue(
            encoder.encode(
              `event: error\ndata: ${JSON.stringify({
                type: 'error',
                error: { type: 'api_error', message },
              })}\n\n`,
            ),
          )
          controller.close()
        } catch {
          // 流已 errored
        }
      }
    },
  })
}

/** 在已有迭代器前插入首个已取得的事件（供"提前触发上游请求"使用） */
async function* prependAsyncIterable<T>(
  iter: AsyncIterator<T>,
  first: T,
): AsyncGenerator<T> {
  yield first
  while (true) {
    const r = await iter.next()
    if (r.done) return
    yield r.value
  }
}

/** UnifiedResponse → Anthropic Messages JSON（非流式） */
function nonStreamingToAnthropic(resp: UnifiedResponse): string {
  const content: unknown[] = []
  for (const block of resp.message.content) {
    if (block.type === 'text') {
      content.push({ type: 'text', text: block.text })
    } else if (block.type === 'tool_use') {
      content.push({ type: 'tool_use', id: block.id, name: block.name, input: block.input })
    } else if (block.type === 'thinking') {
      // A1：非流式 thinking 块回译（Anthropic 形状）
      content.push({ type: 'thinking', thinking: block.thinking, signature: block.signature })
    }
  }
  return JSON.stringify({
    id: resp.id,
    type: 'message',
    role: 'assistant',
    model: resp.model,
    content,
    stop_reason: resp.stopReason,
    stop_sequence: null,
    usage: {
      input_tokens: resp.usage.inputTokens,
      output_tokens: resp.usage.outputTokens,
      ...(resp.usage.cacheReadTokens !== undefined
        ? { cache_read_input_tokens: resp.usage.cacheReadTokens }
        : {}),
      ...(resp.usage.cacheCreationTokens !== undefined
        ? { cache_creation_input_tokens: resp.usage.cacheCreationTokens }
        : {}),
    },
  })
}

/**
 * 上下文超长错误文案归一化（#3）。
 *
 * errors.ts 的 prompt-too-long 分支只认两个特征：消息文本包含
 * "prompt is too long"（大小写不敏感），且 parsePromptTooLongTokenCounts 的
 * 正则能取到 `{actual} tokens > {limit}`。第三方 OpenAI 兼容端点文案各不相同，
 * 不归一化则响应式压缩与 PTL 专用处理都不触发，用户只看到一条原始 400。
 *
 * 返回值保留原文（括号内），便于排障与日志检索；errors.ts 的正则取第一个匹配，
 * 不受尾随原文影响。
 */
export interface ContextLengthInfo {
  /** 请求实际提示词 token 数（拿不到则 undefined） */
  actualTokens?: number
  /** 模型上下文上限 */
  limitTokens?: number
}

/**
 * 已知厂商文案表（样本来源：OpenAI/Azure、DeepSeek、vLLM、Qwen/DashScope）。
 * 新增厂商只加匹配器，不改调用点。
 *
 * 返回 `false` 表示「明确不是提示词超长」（如 max_tokens 超限），立即停止匹配——
 * 否则会落到下方的无数字通用匹配器而被误判成 PTL。
 */
const CONTEXT_LENGTH_MATCHERS: Array<
  (msg: string) => ContextLengthInfo | false | undefined
> = [
  // OpenAI / Azure / vLLM：「This model's maximum context length is 8192 tokens.
  // However, your messages resulted in 9000 tokens.」→ N 即提示词长度。
  msg => {
    const limit = msg.match(/maximum context length is (\d+)\s*tokens?/i)
    if (!limit) return undefined
    const limitTokens = Number(limit[1])
    const resulted = msg.match(/resulted in (\d+)\s*tokens?/i)
    if (resulted) return { actualTokens: Number(resulted[1]), limitTokens }
    // DeepSeek：「you requested N tokens (A in the messages, B in the completion)」
    // A 才是提示词长度。A ≤ limit 说明是 completion/max_tokens 超限而不是提示词超长，
    // 此时改写会误触发压缩（且压缩降不了 max_tokens，可能反复压缩），故返回 false。
    const breakdown = msg.match(/\((\d+)\s*in the messages/i)
    if (breakdown) {
      const messagesTokens = Number(breakdown[1])
      return messagesTokens > limitTokens
        ? { actualTokens: messagesTokens, limitTokens }
        : false
    }
    const requested = msg.match(/you requested (\d+)\s*tokens?/i)
    if (requested) {
      const total = Number(requested[1])
      return total > limitTokens ? { actualTokens: total, limitTokens } : false
    }
    // 只有上限、没有实际值（部分网关）→ PTL 成立，gap 交给调用方降级处理
    return { limitTokens }
  },
  // Qwen / DashScope：「Range of input length should be [1, 30720]」→ 只有上限
  msg => {
    const m = msg.match(/range of input length should be \[1,\s*(\d+)\]/i)
    return m ? { limitTokens: Number(m[1]) } : undefined
  },
  // keketoken / 同类网关（实测 2026-11-23：约 2.0M 估算 token 被拒，896k 被接受）：
  // 「exceeds the model limit. Please shorten the content, remove large attachments,
  //   or start a new task.」+ 中文「本次输入加上历史对话超过了模型上限」。
  // 不带数字 → 只能确认 PTL 成立，gap 交给调用方降级（逐组压缩）。
  // 必须与同网关的「媒体能力拒绝」区分：那条是「这次对话的内容这个模型不接受」
  // /「not accept」，不含 limit/exceeds 语义；若在这里命中会把能力拒绝当 PTL
  // 去压缩（压缩降不了图片能力，死循环）。见 tests/fixtures/provider-errors/。
  msg =>
    /exceeds the model limit|超过(?:了)?模型上限|超過(?:了)?模型上限/i.test(msg)
      ? {}
      : undefined,
  // 无数字文案：Moonshot/Kimi（token length exceeds ... maximum context length）、
  // Gemini 兼容层（input token count exceeds ...）、已归一化的 Anthropic 文案
  msg =>
    /prompt is too long|maximum context length|context length exceeded|token length exceeds|input token count exceeds|input is too long/i.test(
      msg,
    )
      ? {}
      : undefined,
]

/** 匹配上下文超长文案；`false` = 明确不是 PTL，undefined = 未命中 */
export function matchContextLength(
  message: string,
): ContextLengthInfo | false | undefined {
  for (const matcher of CONTEXT_LENGTH_MATCHERS) {
    const info = matcher(message)
    if (info !== undefined) return info
  }
  return undefined
}

/**
 * 把厂商原始文案归一化为 errors.ts 可识别的 PTL 文案。
 * @param opts.status 上游状态码；未知（流式中途错误）时按 4xx 处理
 * @param opts.code   上游 error.code（OpenAI/Azure 的 'context_length_exceeded'）
 */
export function normalizeContextLengthMessage(
  message: string,
  opts: { status?: number; code?: unknown } = {},
): string {
  // 已归一化（Anthropic 直连 / 本函数二次处理）：不重复包装。
  // 不只匹配带数字的形态："prompt is too long" 无数字（如 Moonshot 类文案归一化后）
  // 再走一遍也会被通用匹配器重新包一层，故按前缀语义直接返回。
  if (/prompt is too long/i.test(message)) return message
  // 只处理请求侧错误（400/413/422）。5xx/429 文案里即使出现 context length
  // 也不是 PTL，改写会误触发响应式压缩。status 未知时（流式 error 事件）放行，
  // 由下方文案匹配器把关。
  const status = opts.status
  if (typeof status === 'number' && status !== 400 && status !== 413 && status !== 422) {
    return message
  }
  const codeIsContextLength =
    typeof opts.code === 'string' && /context_length_exceeded/i.test(opts.code)
  const info = matchContextLength(message)
  if (info === false) return message
  if (!info && !codeIsContextLength) return message
  const actual = info ? info.actualTokens : undefined
  const limit = info ? info.limitTokens : undefined
  const canonical =
    actual !== undefined && limit !== undefined
      ? `prompt is too long: ${actual} tokens > ${limit} tokens`
      : limit !== undefined
        ? `prompt is too long: ${limit} tokens maximum`
        : 'prompt is too long'
  return `${canonical} (upstream: ${message})`
}

/**
 * OpenAI APIError → Anthropic error envelope Response。
 * SDK 的 APIError.generate(status, ...) 依据 status 自动构造错误子类
 * （401→AuthenticationError / 404→NotFoundError / 429→RateLimitError / 5xx→InternalServerError），
 * 本函数只负责返回正确的 status + envelope，不实例化错误类。
 */
function toAnthropicErrorResponse(
  err: unknown,
  opts: { hostInferredProtocol?: boolean } = {},
): Response {
  const status =
    err &&
    typeof err === 'object' &&
    'status' in err &&
    typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : 500
  // 上游机器可读错误码（OpenAI SDK APIError#code）。文案会被上游包装/截断甚至
  // 本地化（keketoken 的 403 message 是中文），只有 code 是稳定可匹配的字段 ——
  // 因此必须原样写进 Anthropic 错误信封，供 error-classify 使用。
  const upstreamCode =
    err && typeof err === 'object' && 'code' in err
      ? (err as { code?: unknown }).code
      : undefined
  // 404 + 协议是 host 启发式猜出来的 → 最可能的原因是「端点其实是 Anthropic
  // Messages 格式，被当成 Chat Completions 发过去」。报错本身给出下一步动作，
  // 而不是让用户对着一条 404 自行猜测（#8 衍生的可诊断性改造）。
  // #3：上下文超长文案归一化（errors.ts 只认 "prompt is too long: N tokens > M"）
  const normalizedMessage = normalizeContextLengthMessage(
    err instanceof Error ? err.message : String(err),
    { status, code: upstreamCode },
  )

  const message =
    status === 404 && opts.hostInferredProtocol
      ? `${normalizedMessage} · 当前协议由 base_url host 自动推断为 openai-compatible（配置未声明 type）。` +
        `若该端点是 Anthropic Messages 格式（LiteLLM / anthropic-compatible 代理等），` +
        `请在 settings.json 配置 providers.<name>.type = "anthropic"（firstParty 为兼容写法）。`
      : normalizedMessage

  const type =
    status === 401
      ? 'authentication_error'
      : status === 403
        ? 'permission_error'
        : status === 404
          ? 'not_found_error'
          : status === 429
            ? 'rate_limit_error'
            : status === 400
              ? 'invalid_request_error'
              : 'api_error'
  return new Response(
    JSON.stringify({
      type: 'error',
      error: {
        type,
        message,
        // Anthropic 信封本身没有 code 字段；多带一个不影响 SDK 解析，
        // 但让 classifyProviderError 不必依赖本地化文案。
        ...(typeof upstreamCode === 'string' && upstreamCode.trim()
          ? { code: upstreamCode }
          : {}),
      },
    }),
    {
      status,
      headers: { 'content-type': 'application/json' },
    },
  )
}

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

export interface OpenAIFetchAdapterOptions {
  /** 非 /v1/messages 请求透传使用的 fetch（默认 globalThis.fetch） */
  fetchOverride?: typeof fetch
  /** 测试注入；缺省取当前激活适配器（getCurrentAdapter） */
  adapter?: ProtocolAdapter
  /**
   * 当前协议是由 base_url host 启发式推断出来的（配置既未声明 type，也没设
   * CLAUDE_CODE_API_PROVIDER）。开启后 404 错误会追加可操作提示：Anthropic
   * Messages 格式的网关被误翻成 Chat Completions 时正是 404，而旧行为只有一条
   * 原始 404，用户无从判断是协议错还是模型名错。
   */
  hostInferredProtocol?: boolean
}

/**
 * 创建 OpenAI 兼容 fetch shim。
 * 拦截 `pathname` 为 `/v1/messages` 的调用，当当前适配器协议为 openai-compatible 时
 * 翻译为 OpenAI Chat Completions；其余请求（含 `/v1/messages/count_tokens`）/
 * anthropic 协议透传原 fetch。
 *
 * 注：count_tokens 在这里仍然**不翻译**（透传）。openai-compatible 协议下没有该端点，
 * 但 `tokenEstimation.countMessagesTokensWithAPI` 已对非 anthropic 协议短路为本地估算，
 * 正常链路不会再发这个请求。若将来有直接调用 SDK countTokens 的新入口，需在那里另做处理。
 */
export function createOpenAIFetchAdapter(
  options: OpenAIFetchAdapterOptions = {},
): typeof fetch {
  const { fetchOverride, adapter: explicitAdapter, hostInferredProtocol = false } = options
  const inner = fetchOverride ?? globalThis.fetch

  const shim = async (input: RequestInfo | URL, init?: RequestInit) => {
    let url: string
    try {
      url = input instanceof Request ? input.url : String(input)
    } catch {
      url = ''
    }
    // 只拦截精确的 /v1/messages（可带路径前缀与查询串）。不能再用 includes 子串：
    // /v1/messages/count_tokens（SDK 的 countTokens 路径，带 ?beta=true）也包含该
    // 子串，会被当成聊天请求翻译 → 对上游发起一次真实推理（计费），返回的又是
    // message 形状（无 input_tokens），调用方只能回退估算，纯浪费。
    let pathname = url
    try {
      pathname = new URL(url, 'http://localhost').pathname
    } catch {
      // url 不可解析（空串/非 URL）→ 不拦截，交给下层 fetch 处理
    }
    if (!/\/v1\/messages\/?$/.test(pathname)) {
      return inner(input, init)
    }

    // 中止信号兜底：SDK 0.80 的 fetchWithTimeout 总会传 controller.signal，但
    // input 为 Request 且调用方未传 init 时只能从 Request 上取；不兜底则中止
    // 不会传导到上游请求与 SSE 流（属对上游实现的隐式依赖）。
    const signal = init?.signal ?? (input instanceof Request ? input.signal : undefined)

    const adapter = explicitAdapter ?? getCurrentAdapter()
    // anthropic 协议（含 gemini/bedrock 未注册时的回退）不翻译
    if (adapter.protocolType === 'anthropic') {
      return inner(input, init)
    }

    const bodyText = await readBody(init?.body ?? (input instanceof Request ? input.body : undefined))
    let body: Record<string, unknown>
    try {
      body = JSON.parse(bodyText)
    } catch {
      body = {}
    }
    const request = toAdapterInput(body, signal)

    // openai-compatible 协议：adapter 内部用 OpenAI SDK 自建 fetch，会绕过 fetchOverride
    // （trace 录制 / 代理）。用 withFetch 换底层 fetch 的独立实例，让真实请求经过 override。
    const effectiveAdapter =
      (typeof adapter.withFetch === 'function' &&
        (adapter.withFetch(inner as typeof fetch) as ProtocolAdapter)) ||
      adapter

    try {
      if (body.stream === true) {
        const iterator = unifiedToSdkStream(effectiveAdapter.sendStream(request))
        // 提前触发上游请求：认证/404/网络等初始错误必须在 Response 返回前抛出
        // （→ 错误 status），否则会退化为 200 + error SSE，SDK 拿不到正确的
        // status 分类（401 会被当成 api_error，verifyApiKey 等路径判定错误）。
        let first: IteratorResult<BetaRawMessageStreamEvent>
        try {
          first = await iterator.next()
        } catch (err) {
          if (signal?.aborted) throw err
          return toAnthropicErrorResponse(err, { hostInferredProtocol })
        }
        if (first.done) {
          return toAnthropicErrorResponse(
            new Error('Empty stream from OpenAI-compatible provider'),
            { hostInferredProtocol },
          )
        }
        const sdkEvents = prependAsyncIterable(iterator, first.value)
        const requestId = `msg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
        return new Response(streamToAnthropicSSE(sdkEvents, signal), {
          status: 200,
          headers: {
            'content-type': 'text/event-stream',
            'cache-control': 'no-cache',
            connection: 'keep-alive',
            'request-id': requestId,
            'x-request-id': requestId,
          },
        })
      }
      const resp = await effectiveAdapter.sendNonStreaming(request)
      return new Response(nonStreamingToAnthropic(resp), {
        status: 200,
        headers: {
          'content-type': 'application/json',
          'request-id': resp.id,
          'x-request-id': resp.id,
        },
      })
    } catch (err) {
      // 用户中止：让错误传播（SDK 的 fetch abort → APIUserAbortError），不转成错误 status
      if (signal?.aborted) throw err
      return toAnthropicErrorResponse(err, { hostInferredProtocol })
    }
  }

  // bun-types 的 fetch 类型含静态 preconnect 方法，闭包 shim 无此属性 → cast 收口（既有兼容性处理）
  return shim as typeof fetch
}
