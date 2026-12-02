// tests/services/api/protocol/pricing-tiers.test.ts
//
// 分时段（峰谷）价格档位。依据是目标网关 `/api/pricing` 的 billing_expr：
// deepseek-v4.1-flash 在 Asia/Shanghai 的 09:00–12:00 与 14:00–18:00 为 peak（×2），
// 其余 offpeak。边界必须精确，否则白天会按半价显示（这正是要修的问题）。
import { describe, expect, it } from 'vitest'
import {
  isWithinTier,
  isValidTimezone,
  minutesOfDay,
  parseHhMm,
  resolvePricingMultiplier,
  resolvePricingRates,
  selectLengthTier,
} from 'src/services/api/protocol/pricing-tiers'
import type { AdapterPricing } from 'src/services/api/protocol/types'

/** 与 settings.json 中 keketoken 的真实配置同形 */
const GATEWAY_PRICING: AdapterPricing = {
  currency: 'USD',
  inputMissPerMillion: 0.25,
  inputHitPerMillion: 0.005,
  outputPerMillion: 1.0,
  timezone: 'Asia/Shanghai',
  tiers: [
    { from: '09:00', to: '12:00', multiplier: 2 },
    { from: '14:00', to: '18:00', multiplier: 2 },
  ],
}

const atUtc = (iso: string) => new Date(iso)

describe('parseHhMm', () => {
  it('合法 HH:MM → 分钟数', () => {
    expect(parseHhMm('00:00')).toBe(0)
    expect(parseHhMm('09:30')).toBe(570)
    expect(parseHhMm('23:59')).toBe(1439)
  })

  it('非法输入 → undefined', () => {
    for (const bad of ['24:00', '9:30', '09:60', '', '09', '09:30:00', 'aa:bb']) {
      expect(parseHhMm(bad)).toBeUndefined()
    }
  })
})

describe('minutesOfDay / isValidTimezone', () => {
  it('按 IANA 时区换算（北京时间 = UTC+8）', () => {
    expect(minutesOfDay(atUtc('2026-11-23T02:30:00Z'), 'Asia/Shanghai')).toBe(630)
    expect(minutesOfDay(atUtc('2026-11-23T16:00:00Z'), 'Asia/Shanghai')).toBe(0)
    expect(minutesOfDay(atUtc('2026-11-23T02:30:00Z'), 'UTC')).toBe(150)
  })

  it('时区合法性', () => {
    expect(isValidTimezone('Asia/Shanghai')).toBe(true)
    expect(isValidTimezone('UTC')).toBe(true)
    expect(isValidTimezone('Mars/Olympus')).toBe(false)
    expect(isValidTimezone('')).toBe(false)
  })
})

describe('isWithinTier', () => {
  const peak = { from: '09:00', to: '12:00', multiplier: 2 }

  it('半开区间 [from, to)：起点含、终点不含', () => {
    expect(isWithinTier(peak, 8 * 60 + 59)).toBe(false)
    expect(isWithinTier(peak, 9 * 60)).toBe(true)
    expect(isWithinTier(peak, 11 * 60 + 59)).toBe(true)
    expect(isWithinTier(peak, 12 * 60)).toBe(false)
  })

  it('跨天窗口 22:00–06:00', () => {
    const night = { from: '22:00', to: '06:00', multiplier: 0.5 }
    expect(isWithinTier(night, 23 * 60)).toBe(true)
    expect(isWithinTier(night, 1 * 60)).toBe(true)
    expect(isWithinTier(night, 6 * 60)).toBe(false)
    expect(isWithinTier(night, 12 * 60)).toBe(false)
  })

  it('from === to 视为空窗口（不解释成全天）', () => {
    expect(isWithinTier({ from: '09:00', to: '09:00', multiplier: 2 }, 9 * 60)).toBe(false)
  })
})

describe('resolvePricingMultiplier（真实网关配置）', () => {
  it('没有档位 → 1', () => {
    expect(
      resolvePricingMultiplier(
        { inputMissPerMillion: 0.25, outputPerMillion: 1 },
        atUtc('2026-11-23T02:30:00Z'),
      ),
    ).toBe(1)
  })

  it('北京 10:30 → 2（peak）', () => {
    expect(resolvePricingMultiplier(GATEWAY_PRICING, atUtc('2026-11-23T02:30:00Z'))).toBe(2)
  })

  it('北京 13:00 → 1（两段 peak 之间的谷时）', () => {
    expect(resolvePricingMultiplier(GATEWAY_PRICING, atUtc('2026-11-23T05:00:00Z'))).toBe(1)
  })

  it('北京 15:59 → 2，18:00 → 1（14–18 段）', () => {
    expect(resolvePricingMultiplier(GATEWAY_PRICING, atUtc('2026-11-23T07:59:00Z'))).toBe(2)
    expect(resolvePricingMultiplier(GATEWAY_PRICING, atUtc('2026-11-23T10:00:00Z'))).toBe(1)
  })

  it('北京 08:59 → 1，09:00 → 2（09–12 段边界）', () => {
    expect(resolvePricingMultiplier(GATEWAY_PRICING, atUtc('2026-11-23T00:59:00Z'))).toBe(1)
    expect(resolvePricingMultiplier(GATEWAY_PRICING, atUtc('2026-11-23T01:00:00Z'))).toBe(2)
  })

  it('档位可覆盖顶层时区（跨时区窗口）', () => {
    const pricing: AdapterPricing = {
      inputMissPerMillion: 1,
      outputPerMillion: 1,
      timezone: 'Asia/Shanghai',
      tiers: [{ from: '00:00', to: '23:59', multiplier: 3, timezone: 'UTC' }],
    }
    // 00:30 UTC → 北京时间 08:30，但档位按 UTC 解释 → 命中
    expect(resolvePricingMultiplier(pricing, atUtc('2026-11-23T00:30:00Z'))).toBe(3)
  })

  it('多个窗口重叠时取第一个（行为确定）', () => {
    const pricing: AdapterPricing = {
      inputMissPerMillion: 1,
      outputPerMillion: 1,
      timezone: 'UTC',
      tiers: [
        { from: '09:00', to: '12:00', multiplier: 2 },
        { from: '10:00', to: '11:00', multiplier: 5 },
      ],
    }
    expect(resolvePricingMultiplier(pricing, atUtc('2026-11-23T10:30:00Z'))).toBe(2)
  })
})

/** 与 `gpt-6.1-sol` 的真实配置价同形（`len <= 272000` 为常规价） */
const GPT_PRICING: AdapterPricing = {
  currency: 'USD',
  inputMissPerMillion: 0.5,
  inputHitPerMillion: 0.025,
  outputPerMillion: 2.5,
  cacheWritePerMillion: 0.625,
  lengthTiers: [
    {
      aboveTokens: 272000,
      inputMissPerMillion: 1,
      inputHitPerMillion: 0.05,
      outputPerMillion: 3.75,
      cacheWritePerMillion: 1.25,
    },
  ],
}

describe('selectLengthTier（len 分档）', () => {
  it('没有长度档 → undefined（行为与加档位前一致）', () => {
    expect(selectLengthTier({}, 500_000)).toBeUndefined()
  })

  it('边界：272000 落 base（`len <= N` 成立），272001 才落档位', () => {
    expect(selectLengthTier(GPT_PRICING, 272000)).toBeUndefined()
    expect(selectLengthTier(GPT_PRICING, 272001)?.aboveTokens).toBe(272000)
  })

  it('长度未知（undefined / 0 / NaN）→ base：宁可少一档，不拿假长度选贵档', () => {
    expect(selectLengthTier(GPT_PRICING, undefined)).toBeUndefined()
    expect(selectLengthTier(GPT_PRICING, 0)).toBeUndefined()
    expect(selectLengthTier(GPT_PRICING, Number.NaN)).toBeUndefined()
  })

  it('多档时取"跨越的最后一个阈值"，与数组顺序无关', () => {
    const pricing: AdapterPricing = {
      inputMissPerMillion: 1,
      outputPerMillion: 1,
      lengthTiers: [
        { aboveTokens: 1_000_000, inputMissPerMillion: 4, outputPerMillion: 8 },
        { aboveTokens: 272_000, inputMissPerMillion: 2, outputPerMillion: 4 },
      ],
    }
    expect(selectLengthTier(pricing, 300_000)?.inputMissPerMillion).toBe(2)
    expect(selectLengthTier(pricing, 1_000_001)?.inputMissPerMillion).toBe(4)
  })
})

describe('resolvePricingRates（长度档 × 分时倍率是两个正交维度）', () => {
  it('≤ 272k 用 base，四档缺省值补全（hit 缺省 = miss、write 缺省 = 0）', () => {
    expect(resolvePricingRates({ inputMissPerMillion: 0.5, outputPerMillion: 2 }, 1000)).toEqual({
      inputMissPerMillion: 0.5,
      inputHitPerMillion: 0.5,
      outputPerMillion: 2,
      cacheWritePerMillion: 0,
    })
  })

  it('> 272k 用长度档四档价（不是统一倍数：输出只 ×1.5）', () => {
    const rates = resolvePricingRates(GPT_PRICING, 272_001)
    expect(rates).toMatchObject({ aboveTokens: 272000 })
    expect(rates.inputMissPerMillion).toBeCloseTo(1, 9)
    expect(rates.outputPerMillion).toBeCloseTo(3.75, 9)
    expect(rates.inputHitPerMillion).toBeCloseTo(0.05, 9)
    expect(rates.cacheWritePerMillion).toBeCloseTo(1.25, 9)
  })

  it('长度档缺 hit/write → 按**本档**口径补全（hit = 本档 miss、write = 0），不回落 base', () => {
    // P-A 回归：这里曾回落到 base 的 hit（0.025），于是 miss 用了档位价、hit 用了 base 价，
    // 与 types.ts#PricingLengthTier 的声明和 modelCost.ts#lengthTierKey 的等价判定都不一致。
    const rates = resolvePricingRates(
      {
        ...GPT_PRICING,
        lengthTiers: [{ aboveTokens: 272000, inputMissPerMillion: 1, outputPerMillion: 5 }],
      },
      272_001,
    )
    expect(rates.inputMissPerMillion).toBe(1)
    expect(rates.inputHitPerMillion).toBe(1)
    expect(rates.outputPerMillion).toBe(5)
    expect(rates.cacheWritePerMillion).toBe(0)
  })

  it('长度档与分时倍率互不影响：倍率由 resolvePricingMultiplier 单独给', () => {
    const pricing: AdapterPricing = {
      ...GPT_PRICING,
      timezone: 'Asia/Shanghai',
      tiers: [{ from: '09:00', to: '12:00', multiplier: 2 }],
    }
    // 北京 10:30 = peak
    expect(resolvePricingMultiplier(pricing, atUtc('2026-11-23T02:30:00Z'))).toBe(2)
    // 长度档的选取不受时刻影响，时刻倍率也不受长度影响
    expect(resolvePricingRates(pricing, 100_000).aboveTokens).toBeUndefined()
    expect(resolvePricingRates(pricing, 500_000).aboveTokens).toBe(272000)
  })
})
