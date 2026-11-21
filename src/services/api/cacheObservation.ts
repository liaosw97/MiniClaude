// MiniClaude/src/services/api/cacheObservation.ts
//
// P0 wire/cache 观测（计划 docs/2026-11-01-cache-prefix-optimization-plan.md §4）。
//
// 比较键：`getSessionId()` + 当前 agent 上下文（subagent 各自独立血缘）。
// 不同血缘的请求不互相比较——此前用模块级全局"上一条请求"状态，并发 subagent /
// 压缩 fork 交替请求会互相污染基线，把无关请求报成 prefixBrokenAt（2026-11-10
// obs.log 的 turn=165 prefixBrokenAt=337 即该噪声）。
//
// 另加一条规则：同一血缘内消息数变少时记为 `rebaselined`（压缩 fork / 摘要请求 /
// 侧链），不输出前缀断裂结论，只重建基线。
import { createHash, randomUUID } from 'crypto'
import { getSessionId } from '../../bootstrap/state.js'
import { getAgentContext } from '../../utils/agentContext.js'
import { logForDebugging } from '../../utils/debug.js'

const MAX_OBSERVATIONS = 100
/** 最多同时跟踪的血缘（会话×agent）数；超出按插入顺序淘汰最旧基线 */
const MAX_LINEAGES = 64
/** 消息数超过该值：更深的差异无法比对，不得读作"前缀未变" */
const MAX_TRACKED_MESSAGE_HASHES = 2048
const CACHE_HIT_FIELDS = [
  'prompt_cache_hit_tokens',
  'prompt_tokens_details.cached_tokens',
  'cached_tokens',
] as const
const CACHE_MISS_FIELDS = ['prompt_cache_miss_tokens'] as const

export type ComparisonStatus =
  /** 该血缘没有上一条请求可比（进程内首条，或拿不到血缘键） */
  | 'unavailable'
  /** 与上一条同血缘请求逐条比较过 */
  | 'compared'
  /** 同血缘但消息数变少：压缩 fork / 摘要 / 侧链，不是前缀断裂 */
  | 'rebaselined'

export type RequestObservation = {
  requestId: string
  /** 血缘键的 8 位哈希（不含原始 session id / agent id） */
  lineageHash: string
  turn: number
  requestHash: string
  comparisonStatus: ComparisonStatus
  prefixBrokenAt: number | null
  /** 纯追加（前缀未变且消息数增加）；不可判定时为 null */
  messagesAppendOnly: boolean | null
  prefixTruncated: boolean
  modelChanged: boolean | null
  toolsChanged: boolean | null
  systemChanged: boolean | null
}

export type UsageObservation = {
  requestId: string
  turn: number
  source: 'stream' | 'non-stream'
  reportedHitTokens: number | null
  reportedHitFields: string[]
  reportedMissTokens: number | null
  reportedMissFields: string[]
  reportedCreationTokens: number | null
  reportedCreationFields: string[]
  promptTokens: number | null
  completionTokens: number | null
}

export type CacheObservationFields = {
  read?: readonly string[]
  creation?: readonly string[]
}

export type CacheObservationReport = {
  requests: RequestObservation[]
  usages: UsageObservation[]
}

type LineageBaseline = {
  messageHashes: string[]
  messageCount: number
  truncated: boolean
  modelHash: string
  toolsHash: string
  systemHash: string
}

const requestObservations: RequestObservation[] = []
const usageObservations: UsageObservation[] = []
const baselineByLineage = new Map<string, LineageBaseline>()
const observationSessionId = randomUUID()
let requestTurn = 0
let usageTurn = 0

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex')
}

/**
 * 当前请求血缘键：会话 + agent。
 * 拿不到会话（极端初始化路径）时返回 undefined → 该请求不参与比较。
 */
function lineageKey(): string | undefined {
  try {
    return `${getSessionId()}:${getAgentContext()?.agentId ?? '-'}`
  } catch {
    return undefined
  }
}

function getPath(value: unknown, path: string): unknown {
  let current = value
  for (const part of path.split('.')) {
    if (!current || typeof current !== 'object') return undefined
    current = (current as Record<string, unknown>)[part]
  }
  return current
}

function collectFields(
  usage: unknown,
  paths: readonly string[],
): { value: number | null; fields: string[] } {
  const fields: string[] = []
  let value: number | null = null
  for (const path of paths) {
    const candidate = getPath(usage, path)
    if (typeof candidate === 'number' && Number.isFinite(candidate)) {
      fields.push(path)
      value ??= candidate
    }
  }
  return { value, fields }
}

function isSystemMessage(message: unknown): boolean {
  return (
    !!message &&
    typeof message === 'object' &&
    (message as Record<string, unknown>).role === 'system'
  )
}

/** 逐条比较共享前缀；返回首个差异位置（null = 共享前缀一致） */
function findPrefixBreak(
  previous: string[],
  current: string[],
): { brokenAt: number | null; matches: boolean } {
  const shared = Math.min(previous.length, current.length)
  for (let i = 0; i < shared; i += 1) {
    if (previous[i] !== current[i]) return { brokenAt: i, matches: false }
  }
  return { brokenAt: null, matches: true }
}

function rememberBaseline(
  lineage: string,
  baseline: LineageBaseline,
): void {
  // 删除后重插：让 Map 的插入顺序充当 LRU，淘汰最久未更新的血缘
  baselineByLineage.delete(lineage)
  baselineByLineage.set(lineage, baseline)
  while (baselineByLineage.size > MAX_LINEAGES) {
    const oldest = baselineByLineage.keys().next().value
    if (oldest === undefined) break
    baselineByLineage.delete(oldest)
  }
}

export function observeRequest(payload: unknown): string {
  try {
    const body = payload && typeof payload === 'object'
      ? payload as Record<string, unknown>
      : {}
    const messages = Array.isArray(body.messages) ? body.messages : []
    const prefixTruncated = messages.length > MAX_TRACKED_MESSAGE_HASHES
    const messageHashes = messages
      .slice(0, MAX_TRACKED_MESSAGE_HASHES)
      .map(message => hash(message))
    const modelHash = hash(body.model)
    const toolsHash = hash(body.tools)
    const systemHash = hash(messages.filter(isSystemMessage))

    const lineage = lineageKey()
    const previous = lineage === undefined ? undefined : baselineByLineage.get(lineage)

    let comparisonStatus: ComparisonStatus = 'unavailable'
    let prefixBrokenAt: number | null = null
    let messagesAppendOnly: boolean | null = null
    let modelChanged: boolean | null = null
    let toolsChanged: boolean | null = null
    let systemChanged: boolean | null = null

    if (previous) {
      modelChanged = modelHash !== previous.modelHash
      toolsChanged = toolsHash !== previous.toolsHash
      systemChanged = systemHash !== previous.systemHash
      if (messages.length < previous.messageCount) {
        // 同血缘消息数变少：压缩 fork / 摘要请求 / 侧链，重建基线而非报断裂
        comparisonStatus = 'rebaselined'
      } else {
        comparisonStatus = 'compared'
        const { brokenAt, matches } = findPrefixBreak(previous.messageHashes, messageHashes)
        prefixBrokenAt = brokenAt ?? (messageHashes.length < previous.messageHashes.length
          ? messageHashes.length
          : null)
        messagesAppendOnly =
          matches &&
          !previous.truncated &&
          !prefixTruncated &&
          messages.length > previous.messageCount
      }
    }

    const observation: RequestObservation = {
      requestId: `${observationSessionId}:${requestTurn + 1}`,
      lineageHash: hash(lineage ?? 'unknown').slice(0, 8),
      turn: ++requestTurn,
      requestHash: hash(payload),
      comparisonStatus,
      prefixBrokenAt,
      messagesAppendOnly,
      prefixTruncated,
      modelChanged,
      toolsChanged,
      systemChanged,
    }
    requestObservations.push(observation)
    if (requestObservations.length > MAX_OBSERVATIONS) requestObservations.shift()

    if (lineage !== undefined) {
      rememberBaseline(lineage, {
        messageHashes,
        messageCount: messages.length,
        truncated: prefixTruncated,
        modelHash,
        toolsHash,
        systemHash,
      })
    }

    // 脱敏 debug 摘要：只含哈希与计数，不含原始 payload（计划 §4.5 / A3）。
    // 非 --debug 会话由 logForDebugging 自身丢弃（debug.ts:shouldLogDebugMessage）。
    const show = (value: boolean | null) => (value === null ? 'null' : String(value))
    logForDebugging(
      `api: cache-obs request requestId=${observation.requestId}` +
        ` turn=${observation.turn}` +
        ` requestHash=${observation.requestHash.slice(0, 8)}` +
        ` lineage=${observation.lineageHash}` +
        ` comparisonStatus=${observation.comparisonStatus}` +
        ` prefixBrokenAt=${observation.prefixBrokenAt ?? 'null'}` +
        ` messagesAppendOnly=${show(observation.messagesAppendOnly)}` +
        ` prefixTruncated=${observation.prefixTruncated}` +
        ` modelChanged=${show(observation.modelChanged)}` +
        ` toolsChanged=${show(observation.toolsChanged)}` +
        ` systemChanged=${show(observation.systemChanged)}`,
    )
    return observation.requestId
  } catch {
    // Diagnostics must never affect the provider request.
    return 'untracked'
  }
}

export function observeUsage(
  usage: unknown,
  source: UsageObservation['source'],
  fields: CacheObservationFields = {},
  requestId = 'untracked',
): void {
  try {
    const raw = usage && typeof usage === 'object'
      ? usage as Record<string, unknown>
      : undefined
    const hit = collectFields(raw, fields.read ?? CACHE_HIT_FIELDS)
    const miss = collectFields(raw, CACHE_MISS_FIELDS)
    const creation = collectFields(raw, fields.creation ?? [])
    const record: UsageObservation = {
      requestId,
      turn: ++usageTurn,
      source,
      reportedHitTokens: hit.value,
      reportedHitFields: hit.fields,
      reportedMissTokens: miss.value,
      reportedMissFields: miss.fields,
      reportedCreationTokens: creation.value,
      reportedCreationFields: creation.fields,
      promptTokens: typeof raw?.prompt_tokens === 'number' ? raw.prompt_tokens : null,
      completionTokens: typeof raw?.completion_tokens === 'number' ? raw.completion_tokens : null,
    }
    usageObservations.push(record)
    if (usageObservations.length > MAX_OBSERVATIONS) usageObservations.shift()
    // 缺失字段显式输出 null / none，绝不默认为 0（计划 §4.7）。
    logForDebugging(
      `api: cache-obs usage requestId=${record.requestId}` +
        ` turn=${record.turn}` +
        ` source=${record.source}` +
        ` hit=${record.reportedHitTokens ?? 'null'}` +
        ` hitFields=${record.reportedHitFields.join(',') || 'none'}` +
        ` miss=${record.reportedMissTokens ?? 'null'}` +
        ` missFields=${record.reportedMissFields.join(',') || 'none'}` +
        ` creation=${record.reportedCreationTokens ?? 'null'}` +
        ` creationFields=${record.reportedCreationFields.join(',') || 'none'}` +
        ` prompt=${record.promptTokens ?? 'null'}` +
        ` completion=${record.completionTokens ?? 'null'}`,
    )
  } catch {
    // Diagnostics must never affect the provider response.
  }
}

export function getCacheObservationReport(): CacheObservationReport {
  return {
    requests: requestObservations.map(entry => ({ ...entry })),
    usages: usageObservations.map(entry => ({
      ...entry,
      reportedHitFields: [...entry.reportedHitFields],
      reportedMissFields: [...entry.reportedMissFields],
      reportedCreationFields: [...entry.reportedCreationFields],
    })),
  }
}

export function resetCacheObservationForTestingOnly(): void {
  requestObservations.length = 0
  usageObservations.length = 0
  baselineByLineage.clear()
  requestTurn = 0
  usageTurn = 0
}
