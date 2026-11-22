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
