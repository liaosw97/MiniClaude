/**
 * 计算 claude-hud statusline 载荷里的 `prompt_cache` 字段。
 *
 * 纯函数，无 I/O，便于单测。字段形状与 claude-hud src/render/lines.ts 期望一致：
 *   { warm, caching_observed, ttl, expires_at, hit_ratio }
 *
 * - 命中率用**会话累计**口径：cacheRead / (input + cacheRead + cacheCreation)。
 *   依据：活路径 openai-adapter `toUsage` 保证 input + read + creation === prompt_tokens，
 *   Anthropic 原生 input 不含缓存桶；故三项直接相加即正确，不对累加和做去重
 *   （isCacheCreationOverlapped 是单条判定，套在累加和上会误杀）。
 * - expires_at 锚定「最后一条带真实 usage、且 timestamp 可解析的 assistant 消息」+ ttl。
 *   HUD 语义为近似：消息 timestamp 是响应完成时刻，流式长回答会偏晚几分钟。
 *
 * 约定（“caching_observed 与 expires_at 同生同死”）：
 * - caching_observed=true 时，expires_at 必须是有限整数（可锚定消息）或 0（无锚点）；
 *   warm 只在 expires_at > now 时为 true。不会出现「caching_observed=true 却缺 expires_at」
 *   那种让 HUD 永久显示 expired 的载荷。
 * - 会话从未缓存过（read+creation 都为 0）且命中率为 0 → 返回 null，载荷不写 prompt_cache。
 */
import type { Message } from '../types/message.js'
import { getTokenUsage } from './tokens.js'

export interface PromptCache {
  warm: boolean
  caching_observed: boolean
  ttl: string
  expires_at: number
  hit_ratio: number
}

export interface PromptCacheInput {
  /** 会话消息，末尾为最新。*/
  messages: readonly Message[]
  /** 会话累计 input tokens（不含缓存桶）。*/
  totalInputTokens: number
  /** 会话累计缓存命中 tokens。*/
  totalCacheReadTokens: number
  /** 会话累计缓存写入 tokens。*/
  totalCacheCreationTokens: number
  /** TTL 秒数（>=60）。*/
  ttlSeconds: number
  /** 当前时间（毫秒）。*/
  nowMs: number
}

/** 网关默认 TTL（秒）：30 分钟。*/
export const DEFAULT_PROVIDER_TTL_SECONDS = 1800

/**
 * 从「per-provider adapterConfig > 全局 statusLine 兜底 > 1800」这条优先级里挑 TTL。
 * 入参是已取出的候选值（undefined/NaN/<=0 视为缺省），本函数不读 settings。
 */
export function pickProviderTtlSeconds(
  perProvider: unknown,
  globalFallback: unknown,
  dflt: number = DEFAULT_PROVIDER_TTL_SECONDS,
): number {
  return normalizeTtl(perProvider) ?? normalizeTtl(globalFallback) ?? dflt
}

function normalizeTtl(value: unknown): number | null {
  const n = typeof value === 'number' ? value : typeof value === 'string' ? Number(value) : NaN
  if (!Number.isFinite(n) || n < 60 || n > 86400) return null
  return Math.round(n)
}

/** TTL 秒数转 HUD 认的 ttl 字符串。分钟四舍五入（90→"2m"）。*/
export function ttlSecondsToLabel(seconds: number): string {
  if (seconds === 300) return '5m'
  if (seconds === 3600) return '1h'
  if (seconds === 1800) return '30m'
  return `${Math.max(1, Math.round(seconds / 60))}m`
}

/**
 * 从消息末尾往前找最后一条「带真实 usage 且 timestamp 可解析」的 assistant 消息，
 * 返回其 timestamp（unix 秒）。找不到返回 null。
 */
function anchorSeconds(messages: readonly Message[]): number | null {
  for (let i = messages.length - 1; i >= 0; i--) {
    const message = messages[i]
    if (!message) continue
    const usage = getTokenUsage(message)
    if (!usage) continue
    const ts = typeof message.timestamp === 'string' ? Date.parse(message.timestamp) : NaN
    if (Number.isNaN(ts)) continue
    return Math.floor(ts / 1000)
  }
  return null
}

export function buildPromptCache(input: PromptCacheInput): PromptCache | null {
  const { totalInputTokens, totalCacheReadTokens, totalCacheCreationTokens, ttlSeconds, nowMs } = input
  const promptTotal = totalInputTokens + totalCacheReadTokens + totalCacheCreationTokens
  const hitRatio = promptTotal > 0 ? totalCacheReadTokens / promptTotal : 0
  const cachingObserved = totalCacheReadTokens + totalCacheCreationTokens > 0

  // 从未缓存过、命中率也为 0 → 不写载荷。
  if (!cachingObserved && hitRatio === 0) return null

  const anchor = anchorSeconds(input.messages)
  const nowSec = Math.floor(nowMs / 1000)
  const expiresAt = anchor === null ? 0 : anchor + ttlSeconds
  const warm = anchor !== null && expiresAt > nowSec

  return {
    warm,
    // HUD gates its expiry line solely on `caching_observed`. If we can't anchor
    // an expiry time (no usage-bearing message yet), expires_at would be 0 and HUD
    // renders a permanent "expired" — far worse than showing nothing. So claim
    // "observed" only when we can also give a real expiry. The hit-rate line is
    // unaffected (it reads hit_ratio, not caching_observed).
    caching_observed: cachingObserved && anchor !== null,
    ttl: ttlSecondsToLabel(ttlSeconds),
    expires_at: expiresAt,
    hit_ratio: Math.min(1, Math.max(0, hitRatio)),
  }
}
