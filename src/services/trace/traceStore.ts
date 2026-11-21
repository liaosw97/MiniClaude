/**
 * Trace 存储层
 * 负责 JSONL 文件读写和会话索引管理
 */

import { join, sep, dirname } from 'path'
import { homedir } from 'os'
import { mkdir, appendFile, readFile, writeFile, rename, open } from 'fs/promises'
import { TRACES_DIR, INDEX_FILE, type TraceRecord, type TraceIndex, type SessionMetadata } from './types.js'
import { traceLogger } from './traceLogger.js'
import { withLock, createIndexCache, flushCache, incrementWriteCount } from './index-lock.js'

// 内存缓存实例（全局共享，用于 index.json 的高频读写）
const indexCache = createIndexCache()

/**
 * 获取 traces 目录路径
 * @param configDir 配置目录路径（默认 ~/.claude）
 */
export function getTracesDir(configDir?: string): string {
  const base = configDir || process.env.CLAUDE_CONFIG_DIR || join(homedir(), '.claude')
  return join(base, TRACES_DIR)
}

/**
 * 获取 trace 文件路径
 * @param sessionId 会话 ID
 * @param date 日期（YYYY-MM-DD 格式，默认今天）
 * @param configDir 配置目录路径
 */
export function getTraceFilePath(sessionId: string, date?: string, configDir?: string): string {
  const tracesDir = getTracesDir(configDir)
  const dateStr = date || new Date().toISOString().split('T')[0]
  return join(tracesDir, dateStr, `${sessionId}.jsonl`)
}

/**
 * 获取 index.json 路径
 * @param configDir 配置目录路径
 */
export function getIndexPath(configDir?: string): string {
  return join(getTracesDir(configDir), INDEX_FILE)
}

/**
 * 读取 index.json
 * @param configDir 配置目录路径
 * @returns 索引对象
 */
export async function readIndex(configDir?: string): Promise<TraceIndex> {
  const cacheKey = configDir || 'default'
  const cached = indexCache.get(cacheKey)
  if (cached) return cached as TraceIndex

  const indexPath = getIndexPath(configDir)
  try {
    const content = await readFile(indexPath, 'utf-8')
    const index = JSON.parse(content)
    indexCache.set(cacheKey, index)
    // 缓存内容与磁盘一致，标记为干净，避免 flushCache 重复写盘（#8）
    indexCache.markClean(cacheKey)
    return index
  } catch (error) {
    const empty: TraceIndex = { sessions: [] }
    indexCache.set(cacheKey, empty)
    // #8: 读失败不代表需要落盘空索引——flushCache 可能用空索引覆盖磁盘上的真实索引
    indexCache.markClean(cacheKey)
    return empty
  }
}

/**
 * 扫描所有 JSONL 文件重建 index.json
 * 用于启动时检测不一致或手动修复
 * 与 CLI traceReindex 共用 scan.ts（#1/#29/#31/跨日期合并语义一致），
 * 不再只取首个日期文件、不再用 Object.assign 覆盖扫描值
 */
export async function reindex(configDir?: string): Promise<{ recovered: number; total: number }> {
  const tracesDir = getTracesDir(configDir)

  // 读取现有索引（如果存在）
  let existingIndex: TraceIndex
  try {
    const content = await readFile(getIndexPath(configDir), 'utf-8')
    existingIndex = JSON.parse(content)
  } catch {
    existingIndex = { sessions: [] }
  }

  // 扫描全部 JSONL（动态导入避免与 traceReindex 的静态依赖循环）
  const { scanTraceFiles } = await import('./scan.js')
  const { sessions } = await scanTraceFiles(tracesDir)

  // 仅用旧索引回填扫描未覆盖的字段（不覆盖扫描值：跨日期/续传点/token 以磁盘为准）
  const oldById = new Map(existingIndex.sessions.map(s => [s.id, s]))
  for (const scanned of sessions.values()) {
    const old = oldById.get(scanned.id)
    if (!old) continue
    if (scanned.model === 'unknown' && old.model !== 'unknown') scanned.model = old.model
  }

  const recoveredSessions = Array.from(sessions.values())
    .sort((a, b) => new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime())

  // 只有当有差异时才写回
  const changed = JSON.stringify(recoveredSessions) !== JSON.stringify(existingIndex.sessions)
  if (changed) {
    const newIndex: TraceIndex = { sessions: recoveredSessions }
    // #8/#22: 复用 writeIndex（原子写 tmp+rename + 同步内存缓存并 markClean），
    // 避免直接 writeFile 后缓存标脏导致 flushCache 双写/覆盖
    await writeIndex(newIndex, configDir)
  }

  return {
    recovered: Math.max(0, recoveredSessions.length - existingIndex.sessions.length),
    total: recoveredSessions.length,
  }
}

/**
 * 写入 index.json（原子写：tmp + rename，成功后标记缓存干净）
 * @param index 索引对象
 * @param configDir 配置目录路径
 */
export async function writeIndex(index: TraceIndex, configDir?: string): Promise<void> {
  const cacheKey = configDir || 'default'
  indexCache.set(cacheKey, index)

  const indexPath = getIndexPath(configDir)
  const dir = dirname(indexPath)

  try {
    await mkdir(dir, { recursive: true })
    const tmpPath = indexPath + '.tmp'
    await writeFile(tmpPath, JSON.stringify(index, null, 2))
    await rename(tmpPath, indexPath)
    // 已落盘，缓存不再脏，避免 flushCache 再次写盘（#8）
    indexCache.markClean(cacheKey)
    incrementWriteCount()
  } catch (error) {
    traceLogger.error('Failed to write index', error)
  }
}

/**
 * 创建会话索引条目
 * @param sessionId 会话 ID
 * @param model 模型名称
 * @param configDir 配置目录路径
 */
export async function createSessionEntry(sessionId: string, model: string, configDir?: string): Promise<void> {
  await withLock(`session:${sessionId}`, async () => {
    const index = await readIndex(configDir)
    const entry: SessionMetadata = {
      id: sessionId,
      date: new Date().toISOString().split('T')[0],
      model,
      startedAt: new Date().toISOString(),
      lastActivity: new Date().toISOString(),
      turns: 0,
      lastTurn: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0
    }
    index.sessions.unshift(entry)
    await writeIndex(index, configDir)
  })
}

/**
 * 确保会话条目存在于索引中（不存在则创建，已存在则仅在 model 有值时补全）
 * 会话生命周期闭环（#3）：新会话首次请求时入索引，后续 updateSessionEntry 才能命中
 */
export async function ensureSessionEntry(sessionId: string, model: string, configDir?: string): Promise<void> {
  await withLock(`session:${sessionId}`, async () => {
    const index = await readIndex(configDir)
    const existing = index.sessions.find(s => s.id === sessionId)

    if (existing) {
      // 补全模型名（首次请求可能未知，响应返回后回填）
      if (model && model !== 'unknown' && existing.model !== model) {
        existing.model = model
        await writeIndex(index, configDir)
      }
      return
    }

    const entry: SessionMetadata = {
      id: sessionId,
      date: new Date().toISOString().split('T')[0],
      model: model || 'unknown',
      startedAt: new Date().toISOString(),
      lastActivity: new Date().toISOString(),
      turns: 0,
      lastTurn: 0,
      totalInputTokens: 0,
      totalOutputTokens: 0
    }
    index.sessions.unshift(entry)
    await writeIndex(index, configDir)
  })
}

/**
 * 更新会话索引条目
 * token 字段为**累加**语义（每次响应写入单次请求的增量，#2），
 * turns / lastTurn 为覆盖语义（由 turnCounter 传入的绝对值）。
 */
export async function updateSessionEntry(
  sessionId: string,
  updates: Partial<Pick<SessionMetadata, 'turns' | 'lastTurn' | 'totalInputTokens' | 'totalOutputTokens' | 'cacheHits' | 'lastActivity'>>,
  configDir?: string
): Promise<void> {
  await withLock(`session:${sessionId}`, async () => {
    const index = await readIndex(configDir)
    const session = index.sessions.find(s => s.id === sessionId)

    if (session) {
      // token 累加（读旧值 + 新值）
      if (typeof updates.totalInputTokens === 'number') {
        session.totalInputTokens = (session.totalInputTokens || 0) + updates.totalInputTokens
      }
      if (typeof updates.totalOutputTokens === 'number') {
        session.totalOutputTokens = (session.totalOutputTokens || 0) + updates.totalOutputTokens
      }
      // #4: cacheHits 累加（每次响应 cache_read_input_tokens > 0 计 1 次命中）
      if (typeof updates.cacheHits === 'number') {
        session.cacheHits = (session.cacheHits || 0) + updates.cacheHits
      }
      // turns / lastTurn 覆盖（turnCounter 绝对值）
      if (updates.turns !== undefined) session.turns = updates.turns
      if (updates.lastTurn !== undefined) session.lastTurn = updates.lastTurn
      session.lastActivity = new Date().toISOString()
      await writeIndex(index, configDir)
    }
  })
}

/**
 * 获取会话列表（按 lastActivity 降序）
 * @param configDir 配置目录路径
 * @returns 会话列表
 */
export async function listSessions(configDir?: string): Promise<SessionMetadata[]> {
  const index = await readIndex(configDir)
  return index.sessions.sort((a, b) =>
    new Date(b.lastActivity).getTime() - new Date(a.lastActivity).getTime()
  )
}

/**
 * 获取会话的 trace 记录
 * @param sessionId 会话 ID
 * @param configDir 配置目录路径
 * @returns trace 记录数组
 */
/**
 * 获取会话的 trace 记录
 * #7: 流式逐行读取，坏行跳过（单行损坏不影响整个会话）；避免大文件整读内存占用
 * @param sessionId 会话 ID
 * @param configDir 配置目录路径
 * @returns trace 记录数组
 */
export async function getSessionTrace(sessionId: string, configDir?: string): Promise<TraceRecord[]> {
  const index = await readIndex(configDir)
  const session = index.sessions.find(s => s.id === sessionId)

  if (!session) {
    return []
  }

  const filePath = getTraceFilePath(sessionId, session.date, configDir)
  const records: TraceRecord[] = []

  try {
    const { createReadStream } = await import('fs')
    const { createInterface } = await import('readline')
    const rl = createInterface({ input: createReadStream(filePath, { encoding: 'utf-8' }), crlfDelay: Infinity })
    for await (const line of rl) {
      const trimmed = line.trim()
      if (!trimmed) continue
      try {
        records.push(JSON.parse(trimmed))
      } catch {
        // 跳过损坏行（#7），不因单行损坏丢弃整个会话
      }
    }
  } catch (error) {
    // 文件不存在或不可读
    return []
  }

  return records
}

/**
 * 查询指定 turn 的相邻两条 trace 记录
 * 用于 diff 查看器的数据源
 * turn 不存在时返回 { prev: null, next: null }
 */
export async function getAdjacentRecords(
  sessionId: string,
  turn: number,
  configDir?: string
): Promise<{ prev: TraceRecord | null; next: TraceRecord | null }> {
  if (typeof turn !== 'number' || turn < 1) {
    throw new Error('invalid turn: must be a positive number')
  }
  const records = await getSessionTrace(sessionId, configDir)
  if (records.length === 0) {
    return { prev: null, next: null }
  }

  const sorted = [...records].sort((a, b) => (a.data.turn || 0) - (b.data.turn || 0))
  const idx = sorted.findIndex(r => r.data.turn === turn)

  if (idx === -1) return { prev: null, next: null }

  return {
    prev: idx > 0 ? sorted[idx - 1] : null,
    next: idx < sorted.length - 1 ? sorted[idx + 1] : null,
  }
}

/**
 * 判断文件末尾是否需要先补一个换行。
 *
 * 进程被 kill / 退出时可能在行中间留下半条记录（大记录会分成多次 write）；
 * 若直接 append，下一条记录会与残行合并成一条损坏记录（2026-11-10 的 trace
 * 文件里 turn=38/39 丢失即此类：一条 1.8MB 的 response 与下一条 request
 * 交错成一行）。补换行后最坏结果是丢掉残行，而不是连带丢掉下一条完整记录。
 */
async function needsLeadingNewline(filePath: string): Promise<boolean> {
  let handle: Awaited<ReturnType<typeof open>> | undefined
  try {
    handle = await open(filePath, 'r')
    const { size } = await handle.stat()
    if (size === 0) return false
    const last = Buffer.alloc(1)
    await handle.read(last, 0, 1, size - 1)
    return last[0] !== 0x0a
  } catch {
    // 文件不存在（首次写入）或不可读：不需要补换行，也不要因诊断失败阻断写入
    return false
  } finally {
    await handle?.close().catch(() => {})
  }
}

/**
 * 追加 trace 记录到 JSONL 文件
 * @param sessionId 会话 ID
 * @param record trace 记录
 * @param date 日期（默认今天）
 * @param configDir 配置目录路径
 */
export async function appendTraceRecord(
  sessionId: string,
  record: TraceRecord,
  date?: string,
  configDir?: string
): Promise<void> {
  const filePath = getTraceFilePath(sessionId, date, configDir)
  const dir = filePath.substring(0, filePath.lastIndexOf(sep))

  try {
    await mkdir(dir, { recursive: true })
  } catch (error) {
    traceLogger.error(`Failed to create trace directory ${dir}`, error)
    return
  }

  await withLock(`trace:${filePath}`, async () => {
    try {
      const prefix = (await needsLeadingNewline(filePath)) ? '\n' : ''
      // 单次 appendFile：同一文件的并发写入由 withLock 串行化（跨进程仍可能交错，
      // 需要时用 `trace repair` 清理）
      await appendFile(filePath, prefix + JSON.stringify(record) + '\n')
    } catch (error) {
      traceLogger.error(`Failed to write trace record to ${filePath}`, error)
    }
  })
}

export type TraceRepairReport = {
  filePath: string
  backupPath?: string
  /** 保留的记录数（含从损坏行中打捞的） */
  kept: number
  /** 无法解析的行数 */
  dropped: number
  /** 从损坏行中成功打捞的完整记录数 */
  salvaged: number
}

const RECORD_START = /(^|[^\\])\{"type":"(?:request|response|error)"/g

/**
 * 在 `text` 的 `start`（必须是 `{`）处扫描到匹配的右括号，返回结束下标。
 * 字符串/转义感知，避免把嵌套 JSON 字符串里的括号当成结构括号。
 */
function findJsonEnd(text: string, start: number): number | null {
  let depth = 0
  let inString = false
  let escaped = false
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i]
    if (inString) {
      if (escaped) escaped = false
      else if (ch === '\\') escaped = true
      else if (ch === '"') inString = false
      continue
    }
    if (ch === '"') {
      inString = true
    } else if (ch === '{' || ch === '[') {
      depth += 1
    } else if (ch === '}' || ch === ']') {
      depth -= 1
      if (depth === 0) return i
    }
  }
  return null
}

/**
 * 从损坏行中打捞嵌入的完整记录。
 *
 * 并发/截断损坏的典型形态是“记录 A 的前半段 + 完整记录 B + 记录 A 的剩余部分”，
 * 所以只需在"未被转义的 {\"type\":\"..."候选处按括号配对截出候选 JSON 再尝试解析。
 */
export function salvageTraceRecords(line: string): TraceRecord[] {
  const found: TraceRecord[] = []
  RECORD_START.lastIndex = 0
  let match: RegExpExecArray | null
  while ((match = RECORD_START.exec(line)) !== null) {
    const start = match.index + (match[1]?.length ?? 0)
    const end = findJsonEnd(line, start)
    if (end === null) continue
    try {
      const parsed = JSON.parse(line.slice(start, end + 1)) as TraceRecord
      if (
        parsed &&
        (parsed.type === 'request' || parsed.type === 'response' || parsed.type === 'error') &&
        typeof parsed.data === 'object' &&
        parsed.data !== null
      ) {
        found.push(parsed)
      }
    } catch {
      // 候选起点不是完整记录，继续向后找
    }
  }
  return found
}

/**
 * 修复单个 trace JSONL 文件：丢弃无法解析的行，并尽量打捞损坏行中嵌入的完整记录。
 * 原文件备份为 `<file>.bak`，修复结果原子替换（tmp + rename）。
 */
export async function repairTraceFile(filePath: string): Promise<TraceRepairReport> {
  const { createReadStream, createWriteStream } = await import('fs')
  const { createInterface } = await import('readline')

  const tmpPath = `${filePath}.repair.tmp`
  const backupPath = `${filePath}.bak`
  const out = createWriteStream(tmpPath, { encoding: 'utf-8' })
  const seen = new Set<string>()
  let kept = 0
  let dropped = 0
  let salvaged = 0

  const write = (record: TraceRecord): void => {
    const json = JSON.stringify(record)
    if (seen.has(json)) return
    seen.add(json)
    out.write(json + '\n')
    kept += 1
  }

  const rl = createInterface({
    input: createReadStream(filePath, { encoding: 'utf-8' }),
    crlfDelay: Infinity,
  })
  for await (const line of rl) {
    const trimmed = line.trim()
    if (!trimmed) continue
    try {
      write(JSON.parse(trimmed) as TraceRecord)
      continue
    } catch {
      dropped += 1
    }
    for (const record of salvageTraceRecords(trimmed)) {
      const before = kept
      write(record)
      if (kept > before) salvaged += 1
    }
  }

  const finished = new Promise<void>((resolve, reject) => {
    out.once('finish', resolve)
    out.once('error', reject)
  })
  out.end()
  await finished

  await rename(filePath, backupPath)
  await rename(tmpPath, filePath)

  return { filePath, backupPath, kept, dropped, salvaged }
}
