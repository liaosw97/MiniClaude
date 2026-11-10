/**
 * Trace 录制层
 * 负责拦截 API 请求和响应
 */

import { appendTraceRecord, ensureSessionEntry, updateSessionEntry, readIndex } from './traceStore.js'
import { broadcastTraceRecord } from './traceServer.js'
import type { TraceRecord } from './types.js'
import { traceLogger } from './traceLogger.js'
import { SSEReassembler } from './sse-reassembler.js'
import { normalizeUsage } from './normalize-usage.js'
import { createTurnCounter, type TurnCounter } from './turn-counter.js'
import { wrapWebSocket } from './ws-recorder.js'
import { registerCleanup } from '../../utils/cleanupRegistry.js'

export interface TraceRecorderOptions {
  enabled?: boolean
  storeStreamEvents?: boolean
}

/**
 * 非 JSON 响应体的最多留存字符数。
 * 部分网关的 4xx（如 413 prompt too long）返回 text/html，JSON 解析会失败，
 * 此前整段丢弃，导致错误原文无法用于兼容性核对。
 */
export const RAW_BODY_MAX_CHARS = 8192

/** 是否留存逐条 SSE 原始事件（默认关闭；`--trace-stream-events` 开启） */
export function isStreamEventStorageEnabled(): boolean {
  return process.env.TRACE_STORE_STREAM_EVENTS === 'true'
}

let turnCounter: TurnCounter = createTurnCounter()

/**
 * 进行中的 trace 写入（请求/响应录制）。
 * --print / 快速退出场景下，setImmediate 中的异步写盘可能被进程退出打断；
 * 这里登记所有在途写入，退出时经 registerCleanup 统一等待完成。
 */
const pendingTraceWrites = new Set<Promise<unknown>>()

/** 登记一个在途写入，完成后自动移除 */
function trackTraceWrite(promise: Promise<unknown>): Promise<unknown> {
  pendingTraceWrites.add(promise)
  // 用 finally 而不是 then，避免吞掉错误（错误由调用方各自 catch）
  void promise.finally(() => {
    pendingTraceWrites.delete(promise)
  })
  return promise
}

/**
 * 等待所有在途 trace 写入完成。
 *
 * 除 graceful shutdown 外，**测试也需显式调用**：写入是 fire-and-forget，
 * 若在写入未完成时删除临时目录，Windows 上会抛 EPERM
 * （见 tests/services/trace/traceRecorder.test.ts 的 afterEach；
 * 2026-09-16 全量并行下已实际观察到该失败）。
 */
export function flushPendingTraceWrites(): Promise<void> {
  return Promise.allSettled([...pendingTraceWrites]).then(() => {})
}

let traceCleanupRegistered = false

/** 注册一次退出前 flush（幂等） */
function ensureTraceCleanupRegistered(): void {
  if (traceCleanupRegistered) return
  traceCleanupRegistered = true
  registerCleanup(async () => {
    // gracefulShutdown 的 cleanup 有 2s 预算；trace 记录很小，写入极快
    await flushPendingTraceWrites()
  })
}

/**
 * 从 index.json 恢复 Turn 计数器状态（程序重启后从断点继续）
 */
export async function initTurnCounter(configDir?: string): Promise<void> {
  try {
    const index = await readIndex(configDir)
    const state: Record<string, number> = {}
    for (const session of index.sessions) {
      if (session.lastTurn > 0) {
        state[session.id] = session.lastTurn
      }
    }
    if (Object.keys(state).length > 0) {
      turnCounter = createTurnCounter(state)
    }
  } catch {
    // 读取失败则使用默认空状态
  }
}

/**
 * 脱敏敏感 headers（#20：覆盖更多自定义 token/认证字段）
 */
const SENSITIVE_HEADER_KEYWORDS = [
  'authorization', 'x-api-key', 'api-key', 'apikey', 'proxy-authorization',
  'token', 'auth', 'secret', 'credential', 'password', 'session-key',
]

function redactHeaders(headers: Record<string, string>): Record<string, string> {
  const redacted: Record<string, string> = {}

  for (const [key, value] of Object.entries(headers)) {
    const lowerKey = key.toLowerCase()

    if (lowerKey === 'cookie') {
      // cookie: 完全替换为 ***
      redacted[key] = '***'
    } else if (lowerKey === 'authorization' || lowerKey === 'x-api-key' || SENSITIVE_HEADER_KEYWORDS.some(k => lowerKey.includes(k))) {
      // 敏感字段: 截断为前 12 字符 + ...***
      redacted[key] = value.length > 12 ? value.slice(0, 12) + '...***' : value
    } else {
      redacted[key] = value
    }
  }

  return redacted
}

/**
 * 解析 SSE 流式响应（已废弃，由 SSEReassembler 替代）
 * @deprecated 使用 sse-reassembler.ts 的 SSEReassembler 类替代
 */
async function parseSSEStream(body: ReadableStream<Uint8Array>): Promise<{ chunks: unknown[], usage?: unknown }> {
  const reader = body.getReader()
  const decoder = new TextDecoder()
  const chunks: unknown[] = []
  let usage: unknown = undefined
  let buffer = ''

  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break

      buffer += decoder.decode(value, { stream: true })
      const lines = buffer.split('\n')
      buffer = lines.pop() || ''

      for (const line of lines) {
        if (line.startsWith('data: ')) {
          const data = line.slice(6).trim()
          if (data === '[DONE]') continue

          try {
            const parsed = JSON.parse(data)
            chunks.push(parsed)

            // 提取 usage 从 message_delta 事件
            if (parsed.type === 'message_delta' && parsed.usage) {
              usage = parsed.usage
            }
          } catch {
            // 忽略解析错误
          }
        }
      }
    }
  } finally {
    reader.releaseLock()
  }

  return { chunks, usage }
}

/**
 * 创建 trace fetch wrapper
 * @param sessionId 会话 ID
 * @param configDir 配置目录路径
 * @param options 选项
 * @returns fetch wrapper 或 undefined（trace 未启用时）
 */
export function createTraceFetch(
  sessionId: string,
  configDir?: string,
  options: TraceRecorderOptions = {},
  innerFetch?: typeof globalThis.fetch
): ((input: RequestInfo | URL, init?: RequestInit) => Promise<Response>) | undefined {
  const {
    enabled = true,
    storeStreamEvents = isStreamEventStorageEnabled(),
  } = options

  if (!enabled) {
    return undefined
  }

  return async (input: RequestInfo | URL, init?: RequestInit): Promise<Response> => {
    // 记录请求
    const rawHeaders = init?.headers ? Object.fromEntries(new Headers(init.headers).entries()) : undefined
    let requestBody: unknown = undefined
    try {
      requestBody = init?.body ? JSON.parse(init.body as string) : undefined
    } catch { /* ignore parse errors */ }

    const requestRecord: TraceRecord = {
      type: 'request',
      timestamp: new Date().toISOString(),
      data: {
        body: requestBody,
        headers: rawHeaders ? redactHeaders(rawHeaders) : undefined,
        turn: turnCounter.next(sessionId),
        // 持久化广播字段，供历史数据回放（#21）
        method: init?.method || 'POST',
        path: String(input),
      }
    }

    const requestId = crypto.randomUUID()
    const startTime = Date.now()

    // 确保退出前能 flush 在途写入（幂等注册）
    ensureTraceCleanupRegistered()

    // 异步记录请求，不阻塞 API 调用。
    // 不用 setImmediate 包装：async 函数会在首个 await 处让出事件循环，
    // 且 promise 立即进入 pendingTraceWrites，进程快速退出时退出钩子也能等到它。
    trackTraceWrite((async () => {
      try {
        // #3: 会话生命周期闭环——首次请求将会话写入索引，后续 updateSessionEntry 才能命中
        const model = (requestBody as any)?.model ?? 'unknown'
        await ensureSessionEntry(sessionId, model, configDir)
      } catch { /* 非致命 */ }
      try {
        await appendTraceRecord(sessionId, requestRecord, undefined, configDir)
      } catch (error) {
        traceLogger.error('Failed to record request to JSONL', error)
      }
      try {
        broadcastTraceRecord({
          request_id: requestId,
          // #10: turn 取自记录（请求体通常没有 turn 字段）
          turn: String(requestRecord.data.turn ?? ''),
          timestamp: requestRecord.timestamp,
          duration_ms: 0,
          request: {
            method: init?.method || 'POST',
            path: String(input),
            body: requestBody
          },
          response: { status: 0, body: null },
          transport: 'fetch'
        })
      } catch { /* SSE broadcast failure is non-fatal */ }
    })())

    // 转发给 innerFetch（调用时解析，支持测试 mock）
    const response = await (innerFetch ?? globalThis.fetch)(input, init)

    // 检查是否为 SSE 流式响应
    const contentType = response.headers.get('content-type') || ''
    const isSSE = contentType.includes('text/event-stream')

    const elapsed = Date.now() - startTime

    if (isSSE) {
      // SSE 流式响应：使用 SSEReassembler 重组（在途写入登记，退出时可 flush）
      const responseClone = response.clone()
      trackTraceWrite((async () => {
        const reassembler = new SSEReassembler(storeStreamEvents)
        let reconstructed: ReturnType<SSEReassembler['reconstruct']> = null
        let usage: unknown = undefined
        try {
          const reader = responseClone.body!.getReader()
          while (true) {
            const { done, value } = await reader.read()
            if (done) break
            reassembler.feedBytes(value)
          }
          reconstructed = reassembler.reconstruct()
          usage = reconstructed?.usage
          const normalized = normalizeUsage(usage as any)

          // #3: 响应可能先于请求的 ensureSessionEntry 完成（I/O 竞态），此处再确保一次（幂等）
          await ensureSessionEntry(sessionId, (reconstructed as any)?.model ?? 'unknown', configDir).catch(() => {})

          const responseRecord: TraceRecord = {
            type: 'response',
            timestamp: new Date().toISOString(),
            data: {
              // #10: 响应带 turn 供 viewer 按 turn 与 request 配对（无 turn 会降级为单侧独立条目）
              turn: requestRecord.data.turn,
              body: reconstructed,
              usage: normalized as any,
              normalized_usage: normalized as any,
              status: response.status,
              // 仅显式开启时留存：未知 chunk 形态 / 缺失 id·model 只能从原始逐条事件看出
              ...(storeStreamEvents ? { stream_events: reassembler.getEvents() } : {}),
            }
          }
          await appendTraceRecord(sessionId, responseRecord, undefined, configDir)
          const inputTokens = (normalized as any)?.input_tokens ?? 0
          const outputTokens = (normalized as any)?.output_tokens ?? 0
          // #4: 请求命中缓存 = 响应的 cache_read_input_tokens > 0
          const cacheHits = (normalized as any)?.cache_read_input_tokens > 0 ? 1 : 0
          const currentTurn = turnCounter.current(sessionId)
          await updateSessionEntry(sessionId, {
            turns: currentTurn,
            lastTurn: currentTurn,
            totalInputTokens: inputTokens,
            totalOutputTokens: outputTokens,
            cacheHits,
          }, configDir).catch(() => {})
        } catch (error) {
          traceLogger.error('Failed to reassemble SSE stream', error)
        }
        try {
          broadcastTraceRecord({
            request_id: requestId,
            turn: String(requestRecord.data.turn ?? ''),
            timestamp: new Date().toISOString(),
            duration_ms: elapsed,
            request: { method: init?.method || 'POST', path: String(input), body: requestBody },
            response: { status: response.status, body: reconstructed, usage },
            transport: 'fetch'
          })
        } catch { /* SSE broadcast failure is non-fatal */ }
      })())
    } else {
      // 非流式 JSON 响应（在途写入登记，退出时可 flush）
      const responseClone = response.clone()
      trackTraceWrite((async () => {
        let responseBody: any = undefined
        try {
          // 先一次性读文本再自行解析：json() 失败已消耗 body，原实现的错误原文
          // 会连同异常一起被吞掉（非 JSON 的 4xx → 无任何证据留存）。
          const rawText = await responseClone.text()
          if (rawText.trim() !== '') {
            try {
              responseBody = JSON.parse(rawText)
            } catch {
              responseBody = {
                rawText:
                  rawText.length > RAW_BODY_MAX_CHARS
                    ? rawText.slice(0, RAW_BODY_MAX_CHARS)
                    : rawText,
                truncated: rawText.length > RAW_BODY_MAX_CHARS,
              }
            }
          }
        } catch (error) {
          // 读取失败（连接中断等）：保持 body 为空，不阻塞记录
        }
        // #26: 非流式路径同样写 normalized_usage（消费方按 data?.normalized_usage 优先读取）
        const rawUsage = responseBody?.usage
        const normalized = normalizeUsage(rawUsage as any)

        // #3: 响应可能先于请求的 ensureSessionEntry 完成（I/O 竞态），此处再确保一次（幂等）
        await ensureSessionEntry(sessionId, responseBody?.model ?? 'unknown', configDir).catch(() => {})

        const responseRecord: TraceRecord = {
          type: 'response',
          timestamp: new Date().toISOString(),
          data: {
            // #10: 响应带 turn 供 viewer 按 turn 与 request 配对
            turn: requestRecord.data.turn,
            body: responseBody,
            usage: responseBody?.usage,
            normalized_usage: normalized as any,
            status: response.status,
          }
        }
        try {
          await appendTraceRecord(sessionId, responseRecord, undefined, configDir)
        } catch { /* 非致命 */ }
        try {
          // 更新 session 索引统计（#2: updateSessionEntry 内部累加 token；#4: cacheHits 累加）
          const inputTokens = (normalized as any)?.input_tokens ?? 0
          const outputTokens = (normalized as any)?.output_tokens ?? 0
          const cacheHits = (normalized as any)?.cache_read_input_tokens > 0 ? 1 : 0
          const currentTurn = turnCounter.current(sessionId)
          await updateSessionEntry(sessionId, {
            turns: currentTurn,
            lastTurn: currentTurn,
            totalInputTokens: inputTokens,
            totalOutputTokens: outputTokens,
            cacheHits,
          }, configDir).catch(() => {})
        } catch { /* 非致命 */ }
        try {
          broadcastTraceRecord({
            request_id: requestId,
            turn: String(requestRecord.data.turn ?? ''),
            timestamp: new Date().toISOString(),
            duration_ms: elapsed,
            request: { method: init?.method || 'POST', path: String(input), body: requestBody },
            response: { status: response.status, body: responseBody, usage: responseBody?.usage },
            transport: 'fetch'
          })
        } catch { /* SSE broadcast failure is non-fatal */ }
      })())
    }

    return response
  }
}

/**
 * 启用 WebSocket 追踪，拦截 MCP WebSocket 双向消息
 * WebSocket 未启用时静默跳过，不产生错误
 */
export function enableWebSocketTracing(ws: WebSocket | null): WebSocket | null {
  const wrapped = wrapWebSocket(ws)
  if (!wrapped) {
    // WebSocket 未启用时静默跳过
    return null
  }
  // wrapped WebSocket 已自动记录双向消息
  return wrapped
}

/**
 * 检查 trace 是否启用
 */
export function isTraceEnabled(): boolean {
  return process.env.TRACE_ENABLED === 'true'
}

/**
 * 启用 trace
 */
export function enableTrace(): void {
  process.env.TRACE_ENABLED = 'true'
}

/**
 * 禁用 trace
 */
export function disableTrace(): void {
  process.env.TRACE_ENABLED = 'false'
}
