/**
 * 懒加载模块 — 大数据集按需加载
 *
 * 对于大数据集（>50 条记录），仅解析元数据构建 stub 条目，
 * 完整数据在用户选中时才懒加载。
 *
 * 兼容两种输入格式（#21）：
 * - 广播格式（已有 request_id 的 SSE 实时记录）→ 单条独立 stub
 * - 持久化 TraceRecord（{type, timestamp, data}）→ 按 data.turn 分组配对为一条 stub
 */

import type { TraceEntry } from '../../shared/types'
import { adaptTraceRecords, isTraceRecord } from './adapt'

// ─── 类型定义 ─────────────────────────────────────────────────────────────────

/** Stub 条目（轻量级元数据） */
export interface StubEntry {
  request_id: string
  turn: string
  timestamp: string
  model: string
  method: string
  path: string
  status: number
  duration_ms: number
  transport: string
  /** 原始 JSONL 行号（用于懒加载定位） */
  lineIndex: number
  /** 原始 JSONL 内容（可选，用于小数据集内联） */
  raw?: string
  /** 原始 JSONL 行集合（TraceRecord 按 turn 配对时含 request + response 两行） */
  rawLines?: string[]
}

/** 懒加载状态 */
interface LazyState {
  stubs: StubEntry[]
  fullEntries: Map<string, TraceEntry>
  rawLines: string[]
  isLoaded: boolean
}

// ─── 状态管理 ─────────────────────────────────────────────────────────────────

const state: LazyState = {
  stubs: [],
  fullEntries: new Map(),
  rawLines: [],
  isLoaded: false,
}

// ─── Stub 构建 ────────────────────────────────────────────────────────────────

/**
 * 从 JSONL 行构建 stub 条目
 *
 * 仅提取元数据字段，不解析完整的 request/response body。
 * 兼容广播格式与 TraceRecord 格式（#21）。
 */
export function buildStubEntry(line: string, lineIndex: number): StubEntry | null {
  try {
    const entry = JSON.parse(line)

    // TraceRecord 格式（持久化）：{ type, timestamp, data: { body, turn, method, path, status } }
    if (isTraceRecord(entry)) {
      const data = entry.data ?? {}
      const isResponse = entry.type === 'response'
      const body = (data.body ?? {}) as any
      const model = body.model ?? 'unknown'
      return {
        request_id: `hist-${data.turn ?? lineIndex}-${entry.timestamp}`,
        turn: String(data.turn ?? ''),
        timestamp: entry.timestamp ?? '',
        model,
        method: isResponse ? 'POST' : (data.method ?? 'POST'),
        path: isResponse ? '' : (data.path ?? ''),
        status: isResponse ? (data.status ?? 0) : 0,
        duration_ms: 0,
        transport: 'fetch',
        lineIndex,
        raw: line,
      }
    }

    // 广播格式（实时 SSE 记录 / 旧文件）
    const request = entry.request ?? {}
    const response = entry.response ?? {}

    return {
      request_id: entry.request_id ?? `line-${lineIndex}`,
      turn: String(entry.turn ?? ''),
      timestamp: entry.timestamp ?? '',
      model: request.body?.model ?? 'unknown',
      method: request.method ?? 'POST',
      path: request.path ?? '',
      status: response.status ?? 0,
      duration_ms: entry.duration_ms ?? 0,
      transport: entry.transport ?? 'unknown',
      lineIndex,
      raw: line,
    }
  } catch {
    return null
  }
}

/**
 * 从 JSONL 内容构建 stub 列表
 * 广播格式行单独成 stub；TraceRecord 行按 data.turn 分组配对（request+response → 一条）
 */
export function buildStubList(jsonlContent: string): StubEntry[] {
  const lines = jsonlContent.trim().split('\n')
  state.rawLines = lines
  state.isLoaded = false
  state.fullEntries.clear()

  const stubs: StubEntry[] = []
  const groups = new Map<number, { records: any[]; rawLines: string[] }>()

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i].trim()
    if (!line) continue

    try {
      const parsed = JSON.parse(line)
      if (isTraceRecord(parsed) && typeof parsed.data?.turn === 'number') {
        const turn = parsed.data.turn
        if (!groups.has(turn)) groups.set(turn, { records: [], rawLines: [] })
        groups.get(turn)!.records.push(parsed)
        groups.get(turn)!.rawLines.push(line)
      } else {
        const stub = buildStubEntry(line, i)
        if (stub) stubs.push(stub)
      }
    } catch {
      // 无效 JSON 行跳过
    }
  }

  // TraceRecord 按 turn 分组构建 stub（与 adaptTraceRecords 的 request_id 公式一致）
  const turns = [...groups.keys()].sort((a, b) => a - b)
  for (const turn of turns) {
    const g = groups.get(turn)!
    const req = g.records.find(r => r.type === 'request')
    const res = g.records.find(r => r.type === 'response')
    const reqData = req?.data ?? {}
    const resData = res?.data ?? {}
    const reqBody = (reqData.body ?? {}) as any
    const resBody = (resData.body ?? {}) as any
    stubs.push({
      request_id: req ? `hist-${turn}-${req.timestamp}` : `hist-${turn}-${res?.timestamp ?? ''}`,
      turn: String(turn),
      timestamp: res?.timestamp ?? req?.timestamp ?? '',
      model: resBody.model ?? reqBody.model ?? 'unknown',
      method: reqData.method ?? 'POST',
      path: reqData.path ?? '',
      status: resData.status ?? 0,
      duration_ms: 0,
      transport: 'fetch',
      lineIndex: -1,
      rawLines: g.rawLines,
    })
  }

  state.stubs = stubs
  return stubs
}

/**
 * 从 File 对象构建 stub 列表（异步）
 */
export async function buildStubListFromFile(file: File): Promise<StubEntry[]> {
  const text = await file.text()
  return buildStubList(text)
}

// ─── 完整条目加载 ─────────────────────────────────────────────────────────────

/**
 * 获取完整条目（懒加载）
 *
 * 首次调用时解析原始 JSONL 行并经由 adaptTraceRecords 适配（#21），后续调用返回缓存。
 */
export function getFullEntry(requestId: string): TraceEntry | null {
  // 已缓存
  const cached = state.fullEntries.get(requestId)
  if (cached) return cached

  // 查找对应的 stub
  const stub = state.stubs.find(s => s.request_id === requestId)
  if (!stub) return null

  // 解析完整条目
  try {
    const lines = stub.rawLines && stub.rawLines.length > 0 ? stub.rawLines : (stub.raw ? [stub.raw] : [])
    const records = lines.map(l => JSON.parse(l)).filter(Boolean)
    const adapted = adaptTraceRecords(records)
    const entry = adapted.find(e => e.request_id === requestId) ?? adapted[0] ?? null
    if (entry) {
      state.fullEntries.set(requestId, entry)
      return entry
    }
    return null
  } catch {
    return null
  }
}

/**
 * 预加载指定范围的条目
 */
export function preloadEntries(start: number, count: number): void {
  const end = Math.min(start + count, state.stubs.length)
  for (let i = start; i < end; i++) {
    const stub = state.stubs[i]
    if (stub && !state.fullEntries.has(stub.request_id) && stub.raw) {
      try {
        const entry = JSON.parse(stub.raw) as TraceEntry
        state.fullEntries.set(stub.request_id, entry)
      } catch {
        // 忽略解析错误
      }
    }
  }
}

// ─── 状态查询 ─────────────────────────────────────────────────────────────────

/**
 * 获取所有 stub 条目
 */
export function getStubs(): StubEntry[] {
  return state.stubs
}

/**
 * 获取 stub 条目数量
 */
export function getStubCount(): number {
  return state.stubs.length
}

/**
 * 检查是否已加载完整数据
 */
export function isFullyLoaded(): boolean {
  return state.isLoaded
}

/**
 * 获取已缓存的完整条目数量
 */
export function getCachedCount(): number {
  return state.fullEntries.size
}

/**
 * 清空缓存
 */
export function clearCache(): void {
  state.stubs = []
  state.fullEntries.clear()
  state.rawLines = []
  state.isLoaded = false
}

// ─── 批量操作 ─────────────────────────────────────────────────────────────────

/**
 * 加载所有条目（用于小数据集或导出）
 */
export function loadAllEntries(): TraceEntry[] {
  const entries: TraceEntry[] = []
  for (const stub of state.stubs) {
    const entry = getFullEntry(stub.request_id)
    if (entry) {
      entries.push(entry)
    }
  }
  state.isLoaded = true
  return entries
}

/**
 * 获取指定索引范围的完整条目
 */
export function getEntriesRange(start: number, count: number): TraceEntry[] {
  const entries: TraceEntry[] = []
  const end = Math.min(start + count, state.stubs.length)

  for (let i = start; i < end; i++) {
    const stub = state.stubs[i]
    if (stub) {
      const entry = getFullEntry(stub.request_id)
      if (entry) {
        entries.push(entry)
      }
    }
  }

  return entries
}

// ─── 阈值常量 ─────────────────────────────────────────────────────────────────

/** 懒加载阈值：超过此数量时启用懒加载 */
export const LAZY_THRESHOLD = 50

/**
 * 判断是否应启用懒加载
 */
export function shouldUseLazyLoading(entryCount: number): boolean {
  return entryCount > LAZY_THRESHOLD
}
