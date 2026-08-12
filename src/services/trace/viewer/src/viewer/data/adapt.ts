/**
 * TraceRecord → TraceEntry 适配层（#21）
 *
 * 持久化格式（TraceRecord: { type, timestamp, data: { body, turn, method, path, status, usage, normalized_usage } }）
 * 与 viewer 内部格式（TraceEntry: { request_id, turn, timestamp, request, response, transport }）之间没有共享形状，
 * 历史上各入口直接把原始 TraceRecord 塞进 state.entries，导致历史 / 导出 / 文件拖放全部渲染空白。
 *
 * 所有历史数据入口（历史加载 / 嵌入导出 / 文件拖放 / 懒加载）都必须经过本模块：
 * - request + response 按 data.turn 配对为一个条目（一个 API 调用 = 一个条目）
 * - 广播格式（已有 request_id 的 SSE 实时记录）原样透传，保证幂等
 */

import type { TraceEntry } from '../../shared/types'

/** 是否为持久化 TraceRecord */
export function isTraceRecord(r: any): boolean {
  return !!r && typeof r === 'object' && typeof r.type === 'string' && r.data !== undefined && r.data !== null
}

/** 是否为广播格式（SSE 实时记录，已有 request_id） */
export function isBroadcastRecord(r: any): boolean {
  return !!r && typeof r === 'object' && 'request_id' in r && r.request !== undefined
}

/**
 * 单条记录 → TraceEntry（广播格式透传；独立 TraceRecord 降级为单侧条目）
 */
export function recordToEntry(record: any): TraceEntry | null {
  if (!record || typeof record !== 'object') return null

  if (isBroadcastRecord(record)) {
    return {
      request_id: record.request_id,
      turn: String(record.turn ?? ''),
      timestamp: record.timestamp ?? new Date().toISOString(),
      duration_ms: record.duration_ms ?? 0,
      request: {
        method: record.request?.method ?? 'POST',
        path: record.request?.path ?? '',
        body: record.request?.body ?? null,
      },
      response: {
        status: record.response?.status ?? 0,
        body: record.response?.body ?? null,
        usage: record.response?.usage,
      },
      transport: record.transport ?? 'fetch',
    }
  }

  if (isTraceRecord(record)) {
    const data = record.data ?? {}
    const isResponse = record.type === 'response'
    const body = data.body ?? null
    return {
      request_id: `rec-${record.timestamp}-${record.type}`,
      turn: String(data.turn ?? ''),
      timestamp: record.timestamp ?? new Date().toISOString(),
      duration_ms: 0,
      request: isResponse
        ? { method: 'POST', path: '', body: null }
        : { method: data.method ?? 'POST', path: data.path ?? '', body },
      response: isResponse
        ? { status: data.status ?? 0, body, usage: data.normalized_usage ?? data.usage ?? (body as any)?.usage }
        : { status: 0, body: null, usage: undefined },
      transport: 'fetch',
    }
  }

  return null
}

/**
 * 从 request/response 记录中提取模型名
 */
function extractModel(req: any, res: any): string {
  const resBody = res?.data?.body
  const reqBody = req?.data?.body
  return (resBody as any)?.model ?? (reqBody as any)?.model ?? 'unknown'
}

/**
 * 批量适配：TraceRecord[] / 广播记录[] → TraceEntry[]
 * - 广播记录透传
 * - TraceRecord 按 data.turn 配对（request + response 合成一个条目）
 */
export function adaptTraceRecords(records: unknown[]): TraceEntry[] {
  if (!Array.isArray(records)) return []

  const traceRecords: any[] = []
  const broadcast: any[] = []
  for (const r of records) {
    if (isTraceRecord(r)) traceRecords.push(r)
    else if (isBroadcastRecord(r)) broadcast.push(r)
  }

  const entries: TraceEntry[] = broadcast
    .map(recordToEntry)
    .filter((e): e is TraceEntry => e !== null)

  // 按 turn 分组配对
  const byTurn = new Map<number, { request?: any; response?: any; error?: any }>()
  for (const r of traceRecords) {
    const turn = r.data?.turn
    if (typeof turn !== 'number') {
      // 无 turn 的独立记录降级为单侧条目
      const e = recordToEntry(r)
      if (e) entries.push(e)
      continue
    }
    const group = byTurn.get(turn) ?? {}
    if (r.type === 'request') group.request = r
    else if (r.type === 'response') group.response = r
    else if (r.type === 'error') group.error = r
    byTurn.set(turn, group)
  }

  const turns = [...byTurn.keys()].sort((a, b) => a - b)
  for (const turn of turns) {
    const g = byTurn.get(turn)!
    const req = g.request
    const res = g.response
    const reqBody = req?.data?.body ?? null
    const resBody = res?.data?.body ?? null
    const usage = res?.data?.normalized_usage ?? res?.data?.usage ?? (resBody as any)?.usage
    const requestId = req ? `hist-${turn}-${req.timestamp}` : `hist-${turn}-${res?.timestamp ?? ''}`

    entries.push({
      request_id: requestId,
      turn: String(turn),
      timestamp: res?.timestamp ?? req?.timestamp ?? '',
      duration_ms: 0,
      request: {
        method: req?.data?.method ?? 'POST',
        path: req?.data?.path ?? '',
        body: reqBody,
      },
      response: {
        status: res?.data?.status ?? 0,
        body: resBody,
        usage,
      },
      transport: 'fetch',
    })
  }

  return entries
}

// extractModel 供 lazy 等模块复用
export { extractModel }
