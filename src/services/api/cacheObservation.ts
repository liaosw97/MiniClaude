import { createHash, randomUUID } from 'crypto'
import { logForDebugging } from '../../utils/debug.js'

const MAX_OBSERVATIONS = 100
const MAX_TRACKED_MESSAGE_HASHES = 2048
const CACHE_HIT_FIELDS = [
  'prompt_cache_hit_tokens',
  'prompt_tokens_details.cached_tokens',
  'cached_tokens',
] as const
const CACHE_MISS_FIELDS = ['prompt_cache_miss_tokens'] as const

type RequestObservation = {
  requestId: string
  turn: number
  requestHash: string
  prefixBrokenAt: number | null
  appendOnly: boolean
  /** 消息数超过 MAX_TRACKED_MESSAGE_HASHES：更深的差异无法比对，不得读作“前缀未变” */
  prefixTruncated: boolean
  modelChanged: boolean
  toolsChanged: boolean
  systemChanged: boolean
}

type UsageObservation = {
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

const requestObservations: RequestObservation[] = []
const usageObservations: UsageObservation[] = []
const observationSessionId = randomUUID()
let previousMessageHashes: string[] | undefined
let previousMessageCount = 0
let previousMessageTruncated = false
let requestTurn = 0
let usageTurn = 0
let previousModelHash: string | undefined
let previousToolsHash: string | undefined
let previousSystemHash: string | undefined

function hash(value: unknown): string {
  return createHash('sha256').update(JSON.stringify(value) ?? 'undefined').digest('hex')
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
    let prefixBrokenAt: number | null = null
    let appendOnly = false
    if (previousMessageHashes) {
      const sharedLength = Math.min(previousMessageHashes.length, messageHashes.length)
      let prefixMatches = true
      for (let i = 0; i < sharedLength; i++) {
        if (previousMessageHashes[i] !== messageHashes[i]) {
          prefixBrokenAt = i
          prefixMatches = false
          break
        }
      }
      if (prefixMatches && messageHashes.length >= previousMessageHashes.length) {
        prefixBrokenAt = null
      } else if (prefixMatches) {
        prefixBrokenAt = sharedLength
      }
      appendOnly =
        prefixMatches &&
        !previousMessageTruncated &&
        !prefixTruncated &&
        messages.length > previousMessageCount
    }

    const modelHash = hash(body.model)
    const toolsHash = hash(body.tools)
    const systemHash = hash(messages.filter(message =>
      message && typeof message === 'object' &&
      (message as Record<string, unknown>).role === 'system',
    ))
    const observation: RequestObservation = {
      requestId: `${observationSessionId}:${requestTurn + 1}`,
      turn: ++requestTurn,
      requestHash: hash(payload),
      appendOnly,
      prefixBrokenAt,
      prefixTruncated,
      modelChanged: previousMessageHashes !== undefined && modelHash !== previousModelHash,
      toolsChanged: previousMessageHashes !== undefined && toolsHash !== previousToolsHash,
      systemChanged: previousMessageHashes !== undefined && systemHash !== previousSystemHash,
    }
    requestObservations.push(observation)
    if (requestObservations.length > MAX_OBSERVATIONS) requestObservations.shift()
    previousMessageHashes = messageHashes
    previousMessageCount = messages.length
    previousMessageTruncated = prefixTruncated
    previousModelHash = modelHash
    previousToolsHash = toolsHash
    previousSystemHash = systemHash
    // 脱敏 debug 摘要：只含哈希与计数，不含原始 payload（计划 §4.5 / A3）。
    // logForDebugging 自身保证非 --debug 会话不落盘（debug.ts:shouldLogDebugMessage）。
    logForDebugging(
      `api: cache-obs request requestId=${observation.requestId}` +
        ` turn=${observation.turn}` +
        ` requestHash=${observation.requestHash.slice(0, 8)}` +
        ` prefixBrokenAt=${observation.prefixBrokenAt ?? 'null'}` +
        ` appendOnly=${observation.appendOnly}` +
        ` prefixTruncated=${observation.prefixTruncated}` +
        ` modelChanged=${observation.modelChanged}` +
        ` toolsChanged=${observation.toolsChanged}` +
        ` systemChanged=${observation.systemChanged}`,
    )
    return observation.requestId
  } catch {
    // Diagnostics must never affect the provider request.
    return 'untracked'
  }
}

// Previous request identity is stored only as hashes, never as raw fields.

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
  requestTurn = 0
  usageTurn = 0
  previousMessageHashes = undefined
  previousMessageCount = 0
  previousMessageTruncated = false
  previousModelHash = undefined
  previousToolsHash = undefined
  previousSystemHash = undefined
}
