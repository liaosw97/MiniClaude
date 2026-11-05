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
        const message = err instanceof Error ? err.message : String(err)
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
 * OpenAI APIError → Anthropic error envelope Response。
 * SDK 的 APIError.generate(status, ...) 依据 status 自动构造错误子类
 * （401→AuthenticationError / 404→NotFoundError / 429→RateLimitError / 5xx→InternalServerError），
 * 本函数只负责返回正确的 status + envelope，不实例化错误类。
 */
function toAnthropicErrorResponse(err: unknown): Response {
  const status =
    err &&
    typeof err === 'object' &&
    'status' in err &&
    typeof (err as { status?: unknown }).status === 'number'
      ? (err as { status: number }).status
      : 500
  const message = err instanceof Error ? err.message : String(err)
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
  return new Response(JSON.stringify({ type: 'error', error: { type, message } }), {
    status,
    headers: { 'content-type': 'application/json' },
  })
}

// ---------------------------------------------------------------------------
// 主入口
// ---------------------------------------------------------------------------

export interface OpenAIFetchAdapterOptions {
  /** 非 /v1/messages 请求透传使用的 fetch（默认 globalThis.fetch） */
  fetchOverride?: typeof fetch
  /** 测试注入；缺省取当前激活适配器（getCurrentAdapter） */
  adapter?: ProtocolAdapter
}

/**
 * 创建 OpenAI 兼容 fetch shim。
 * 拦截 `pathname` 为 `/v1/messages` 的调用，当当前适配器协议为 openai-compatible 时
 * 翻译为 OpenAI Chat Completions；其余请求（含 `/v1/messages/count_tokens`）/
 * anthropic 协议透传原 fetch。
 */
export function createOpenAIFetchAdapter(
  options: OpenAIFetchAdapterOptions = {},
): typeof fetch {
  const { fetchOverride, adapter: explicitAdapter } = options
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
    const request = toAdapterInput(body, init?.signal)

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
          if (init?.signal?.aborted) throw err
          return toAnthropicErrorResponse(err)
        }
        if (first.done) {
          return toAnthropicErrorResponse(
            new Error('Empty stream from OpenAI-compatible provider'),
          )
        }
        const sdkEvents = prependAsyncIterable(iterator, first.value)
        const requestId = `msg_${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`
        return new Response(streamToAnthropicSSE(sdkEvents, init?.signal), {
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
      if (init?.signal?.aborted) throw err
      return toAnthropicErrorResponse(err)
    }
  }

  // bun-types 的 fetch 类型含静态 preconnect 方法，闭包 shim 无此属性 → cast 收口（既有兼容性处理）
  return shim as typeof fetch
}
