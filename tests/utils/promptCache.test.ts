import { describe, it, expect } from 'vitest'
import {
  buildPromptCache,
  pickProviderTtlSeconds,
  ttlSecondsToLabel,
  type PromptCacheInput,
} from '../../src/utils/promptCache'
import type { Message } from '../../src/types/message'

const NOW_MS = Date.UTC(2026, 11, 2, 12, 0, 0) // 2026-12-02T12:00:00Z
const NOW_SEC = Math.floor(NOW_MS / 1000)

/** 构造一条带真实 usage 的 assistant 消息（citation-free）。 */
function assistantAt(secondsAgo: number, usage: Partial<{
  input_tokens: number
  output_tokens: number
  cache_creation_input_tokens: number
  cache_read_input_tokens: number
}> = {}): Message {
  const ts = new Date(NOW_MS - secondsAgo * 1000).toISOString()
  return {
    type: 'assistant',
    uuid: `u-${secondsAgo}-${Math.random().toString(36).slice(2, 8)}`,
    timestamp: ts,
    message: {
      role: 'assistant',
      model: 'deepseek-v4.1-flash',
      content: [{ type: 'text', text: 'hi' }],
      usage: {
        input_tokens: 100,
        output_tokens: 10,
        cache_creation_input_tokens: 0,
        cache_read_input_tokens: 900,
        ...usage,
      },
    },
  } as unknown as Message
}

function input(
  overrides: Partial<PromptCacheInput> & { messages?: Message[] } = {},
): PromptCacheInput {
  return {
    messages: overrides.messages ?? [],
    totalInputTokens: overrides.totalInputTokens ?? 0,
    totalCacheReadTokens: overrides.totalCacheReadTokens ?? 0,
    totalCacheCreationTokens: overrides.totalCacheCreationTokens ?? 0,
    ttlSeconds: overrides.ttlSeconds ?? 1800,
    nowMs: overrides.nowMs ?? NOW_MS,
  }
}

describe('pickProviderTtlSeconds', () => {
  it('per-provider 优先于全局兜底', () => {
    expect(pickProviderTtlSeconds(600, 300)).toBe(600)
  })
  it('per-provider 缺省时用全局兜底', () => {
    expect(pickProviderTtlSeconds(undefined, 600)).toBe(600)
  })
  it('都缺省时用默认 1800', () => {
    expect(pickProviderTtlSeconds(undefined, undefined)).toBe(1800)
  })
  it('越界/非法值视为缺省（<60 或 >86400 或 NaN）', () => {
    expect(pickProviderTtlSeconds(0, 600)).toBe(600)
    expect(pickProviderTtlSeconds(59, 600)).toBe(600)
    expect(pickProviderTtlSeconds(99999, 600)).toBe(600)
    expect(pickProviderTtlSeconds('abc', 600)).toBe(600)
    expect(pickProviderTtlSeconds(NaN, 600)).toBe(600)
  })
})

describe('buildPromptCache', () => {
  it('无缓存（read+creation 都为 0 且命中率为 0）→ 返回 null', () => {
    const out = buildPromptCache(
      input({
        messages: [assistantAt(60, { cache_read_input_tokens: 0, cache_creation_input_tokens: 0 })],
        totalInputTokens: 1000,
      }),
    )
    expect(out).toBeNull()
  })

  it('累计命中率 = read / (input + read + creation)', () => {
    const out = buildPromptCache(
      input({
        messages: [assistantAt(60)],
        totalInputTokens: 1000,
        totalCacheReadTokens: 3000,
        totalCacheCreationTokens: 1000,
      }),
    )
    expect(out).not.toBeNull()
    // 3000 / (1000+3000+1000) = 0.6
    expect(out!.hit_ratio).toBeCloseTo(0.6, 6)
    expect(out!.caching_observed).toBe(true)
  })

  it('expires_at = 最后一条带真实 usage 的 assistant timestamp + ttl', () => {
    const out = buildPromptCache(
      input({
        messages: [assistantAt(120), assistantAt(60)],
        totalCacheReadTokens: 900,
        ttlSeconds: 1800,
      }),
    )
    // 最后一条在 60 秒前 → expires_at = (NOW-60) + 1800
    expect(out!.expires_at).toBe(NOW_SEC - 60 + 1800)
    expect(out!.warm).toBe(true)
    expect(out!.ttl).toBe('30m')
  })

  it('expires_at 已过去 → warm=false（但 expires_at 仍是有效整数）', () => {
    const out = buildPromptCache(
      input({
        messages: [assistantAt(3600)], // 1 小时前，ttl 30 分钟已经过了
        totalCacheReadTokens: 900,
        ttlSeconds: 1800,
      }),
    )
    expect(out!.warm).toBe(false)
    expect(Number.isInteger(out!.expires_at)).toBe(true)
  })

  it('跳过 timestamp 无法解析的消息，继续往前找', () => {
    const good = assistantAt(120)
    const bad = { ...assistantAt(60) } as Message
    bad.timestamp = 'not-a-date'
    const out = buildPromptCache(
      input({ messages: [good, bad], totalCacheReadTokens: 900, ttlSeconds: 1800 }),
    )
    // 用 120 秒前那条，而不是坏的 60 秒前
    expect(out!.expires_at).toBe(NOW_SEC - 120 + 1800)
  })

  it('跳过 synthetic / 无 usage 的 assistant 消息', () => {
    const real = assistantAt(120)
    const noUsage = {
      type: 'assistant',
      uuid: 'x',
      timestamp: new Date(NOW_MS - 60 * 1000).toISOString(),
      message: { role: 'assistant', model: 'synthetic', content: [{ type: 'text', text: 'x' }] },
    } as unknown as Message
    const out = buildPromptCache(
      input({ messages: [real, noUsage], totalCacheReadTokens: 900, ttlSeconds: 1800 }),
    )
    expect(out!.expires_at).toBe(NOW_SEC - 120 + 1800)
  })

  it('无锚点时不得宣称 caching_observed（否则 HUD 永久 expired）', () => {
    // 计数器已恢复但 messages 还没灌进来：只有命中率、没有可锚定的 assistant 消息
    const out = buildPromptCache(
      input({ messages: [], totalInputTokens: 1000, totalCacheReadTokens: 3000 }),
    )
    expect(out).not.toBeNull()
    expect(out!.hit_ratio).toBeCloseTo(0.75, 6)
    // 无锚点 → expires_at 为 0，此时必须 caching_observed=false，
    // 否则 HUD 的失效行会把它渲染成永久 "expired"。
    expect(out!.caching_observed).toBe(false)
    expect(out!.expires_at).toBe(0)
    expect(out!.warm).toBe(false)
  })

  it('ttl 字符串映射：300→5m, 3600→1h, 1800→30m, 90→2m(round)', () => {
    expect(ttlSecondsToLabel(300)).toBe('5m')
    expect(ttlSecondsToLabel(3600)).toBe('1h')
    expect(ttlSecondsToLabel(1800)).toBe('30m')
    expect(ttlSecondsToLabel(90)).toBe('2m') // Math.round(90/60)=2
  })

  it('载荷自洽护栏：宣称 observed 必有有限整数 expires_at，warm 与时间一致', () => {
    const cases = [
      buildPromptCache(input({ messages: [assistantAt(60)], totalCacheReadTokens: 900 })),
      buildPromptCache(input({ messages: [assistantAt(3600)], totalCacheReadTokens: 900 })),
      // 无锚点分支也必须进护栏（正是 B1 最危险的分支）
      buildPromptCache(input({ messages: [], totalInputTokens: 1000, totalCacheReadTokens: 3000 })),
    ]
    for (const out of cases) {
      expect(out).not.toBeNull()
      expect(Number.isFinite(out!.expires_at)).toBe(true)
      expect(Number.isInteger(out!.expires_at)).toBe(true)
      // 关键不变式：HUD 只 gate caching_observed，所以宣称 observed 就不能给 0 失效时间
      if (out!.caching_observed) {
        expect(out!.expires_at).toBeGreaterThan(0)
      }
      if (out!.expires_at > 0) {
        expect(out!.warm).toBe(out!.expires_at > NOW_SEC)
      }
    }
  })
})
