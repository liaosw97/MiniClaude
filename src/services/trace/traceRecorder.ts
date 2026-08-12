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

export interface TraceRecorderOptions {
  enabled?: boolean
  storeStreamEvents?: boolean
}

let turnCounter: TurnCounter = createTurnCounter()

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
  const { enabled = true, storeStreamEvents = false } = options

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

    // 异步记录请求，不阻塞 API 调用
    setImmediate(async () => {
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
    })

    // 转发给 innerFetch（调用时解析，支持测试 mock）
    const response = await (innerFetch ?? globalThis.fetch)(input, init)

    // 检查是否为 SSE 流式响应
    const contentType = response.headers.get('content-type') || ''
    const isSSE = contentType.includes('text/event-stream')

    const elapsed = Date.now() - startTime

    if (isSSE) {
      // SSE 流式响应：使用 SSEReassembler 重组
      const responseClone = response.clone()
      setImmediate(async () => {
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
              body: reconstructed,
              usage: normalized as any,
              normalized_usage: normalized as any,
              status: response.status,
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
      })
    } else {
      // 非流式 JSON 响应
      const responseClone = response.clone()
      setImmediate(async () => {
        let responseBody: any = undefined
        try {
          responseBody = await responseClone.json()
        } catch (error) {
          // 忽略响应解析错误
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
      })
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
