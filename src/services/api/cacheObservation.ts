import { createHash } from 'crypto'

const MAX_OBSERVATIONS = 100
const MAX_TRACKED_MESSAGE_HASHES = 2048
const CACHE_HIT_FIELDS = [
  'prompt_cache_hit_tokens',
  'prompt_tokens_details.cached_tokens',
  'cached_tokens',
] as const
const CACHE_MISS_FIELDS = ['prompt_cache_miss_tokens'] as const

type RequestObservation = {
  turn: number
  requestHash: string
  prefixBrokenAt: number | null
  modelChanged: boolean
  toolsChanged: boolean
  systemChanged: boolean
}

type UsageObservation = {
  turn: number
  source: 'stream' | 'non-stream'
  reportedHitTokens: number | null
  reportedHitFields: string[]
  reportedMissTokens: number | null
  reportedMissFields: string[]
  promptTokens: number | null
  completionTokens: number | null
}

export type CacheObservationReport = {
  requests: RequestObservation[]
  usages: UsageObservation[]
}

const requestObservations: RequestObservation[] = []
const usageObservations: UsageObservation[] = []
let previousMessageHashes: string[] | undefined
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

export function observeRequest(payload: unknown): void {
  try {
    const body = payload && typeof payload === 'object'
      ? payload as Record<string, unknown>
      : {}
    const messages = Array.isArray(body.messages) ? body.messages : []
    const messageHashes = messages
      .slice(0, MAX_TRACKED_MESSAGE_HASHES)
      .map(message => hash(message))
    let prefixBrokenAt: number | null = null
    if (previousMessageHashes) {
      const sharedLength = Math.min(previousMessageHashes.length, messageHashes.length)
      prefixBrokenAt = sharedLength
      for (let i = 0; i < sharedLength; i++) {
        if (previousMessageHashes[i] !== messageHashes[i]) {
          prefixBrokenAt = i
          break
        }
      }
    }

    const modelHash = hash(body.model)
    const toolsHash = hash(body.tools)
    const systemHash = hash(body.system)
    const observation: RequestObservation = {
      turn: ++requestTurn,
      requestHash: hash(payload),
      prefixBrokenAt,
      modelChanged: previousMessageHashes !== undefined && modelHash !== previousModelHash,
      toolsChanged: previousMessageHashes !== undefined && toolsHash !== previousToolsHash,
      systemChanged: previousMessageHashes !== undefined && systemHash !== previousSystemHash,
    }
    requestObservations.push(observation)
    if (requestObservations.length > MAX_OBSERVATIONS) requestObservations.shift()
    previousMessageHashes = messageHashes
    previousModelHash = modelHash
    previousToolsHash = toolsHash
    previousSystemHash = systemHash
  } catch {
    // Diagnostics must never affect the provider request.
  }
}

// Previous request identity is stored only as hashes, never as raw fields.

export function observeUsage(usage: unknown, source: UsageObservation['source']): void {
  try {
    const raw = usage && typeof usage === 'object'
      ? usage as Record<string, unknown>
      : undefined
    const hit = collectFields(raw, CACHE_HIT_FIELDS)
    const miss = collectFields(raw, CACHE_MISS_FIELDS)
    usageObservations.push({
      turn: ++usageTurn,
      source,
      reportedHitTokens: hit.value,
      reportedHitFields: hit.fields,
      reportedMissTokens: miss.value,
      reportedMissFields: miss.fields,
      promptTokens: typeof raw?.prompt_tokens === 'number' ? raw.prompt_tokens : null,
      completionTokens: typeof raw?.completion_tokens === 'number' ? raw.completion_tokens : null,
    })
    if (usageObservations.length > MAX_OBSERVATIONS) usageObservations.shift()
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
    })),
  }
}

export function resetCacheObservationForTestingOnly(): void {
  requestObservations.length = 0
  usageObservations.length = 0
  requestTurn = 0
  usageTurn = 0
  previousMessageHashes = undefined
  previousModelHash = undefined
  previousToolsHash = undefined
  previousSystemHash = undefined
}
