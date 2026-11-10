/**
 * Trace 记录类型定义
 */

export interface TraceRecord {
  type: 'request' | 'response' | 'error'
  timestamp: string
  data: {
    body?: unknown
    /** 原始请求头（已脱敏） */
    headers?: Record<string, string>
    /** SSE 原始事件逐条留存，仅 TRACE_STORE_STREAM_EVENTS=true 时存在 */
    stream_events?: unknown[]
    turn?: number
    /** 请求方法（request 记录；持久化广播格式的 method，供历史数据回放） */
    method?: string
    /** 请求路径（request 记录） */
    path?: string
    /** HTTP 状态码（response 记录） */
    status?: number
    usage?: {
      input_tokens: number
      output_tokens: number
      cache_read_input_tokens?: number
    }
    normalized_usage?: {
      input_tokens: number | null
      output_tokens: number | null
      total_tokens: number | null
      cache_read_input_tokens: number | null
      cache_creation_input_tokens: number | null
    }
    error?: {
      type: string
      message: string
      statusCode?: number
    }
  }
}

export interface SessionMetadata {
  id: string
  date: string
  model: string
  startedAt: string
  lastActivity: string
  turns: number
  lastTurn: number
  totalInputTokens: number
  totalOutputTokens: number
  errors?: number
  cacheHits?: number
  cacheHitRate?: number
}

export interface TraceIndex {
  sessions: SessionMetadata[]
}

export const TRACES_DIR = 'traces'
export const INDEX_FILE = 'index.json'
