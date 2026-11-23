// tests/services/api/protocol/registry-pricing.test.ts
//
// A6：adapterConfig.pricing / models.<id>.pricing 的收窄与生效。
// 之前 adapterConfig 没有 pricing 字段——写进 settings 会被 registry 丢弃（静默），
// 这里锁住"要么生效、要么明确告警"的行为。
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { getInitialSettings } from 'src/utils/settings/settings'
import { adapterRegistry, initAdapters, getCurrentAdapter } from 'src/services/api/protocol/registry'
import type { OpenAICompatibleAdapter } from 'src/services/api/protocol/openai-adapter'

vi.mock('src/utils/settings/settings', () => ({
  getInitialSettings: vi.fn(),
}))

const mockGetInitialSettings = vi.mocked(getInitialSettings)

function providerWith(adapterConfig: Record<string, unknown>, models?: Record<string, Record<string, unknown>>) {
  return {
    providers: {
      deepseek: {
        type: 'openai-compatible',
        env: {
          ANTHROPIC_BASE_URL: 'https://api.deepseek.com/v1',
          ANTHROPIC_AUTH_TOKEN: 'sk-deepseek',
        },
        adapterConfig,
        ...(models ? { models } : {}),
      },
    },
  } as never
}

function deepseekAdapter(): OpenAICompatibleAdapter {
  return getCurrentAdapter('deepseek') as unknown as OpenAICompatibleAdapter
}

describe('adapterConfig.pricing（A6）', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    adapterRegistry.reset()
    mockGetInitialSettings.mockReset()
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  it('provider 级价格表原样进入适配器', () => {
    mockGetInitialSettings.mockReturnValue(
      providerWith({
        pricing: {
          currency: 'CNY',
          inputMissPerMillion: 0.5,
          inputHitPerMillion: 0.01,
          outputPerMillion: 2,
        },
      }),
    )

    initAdapters()

    expect(deepseekAdapter().getPricing()).toEqual({
      currency: 'CNY',
      inputMissPerMillion: 0.5,
      inputHitPerMillion: 0.01,
      outputPerMillion: 2,
    })
  })

  it('models.<id>.pricing 覆盖 provider 级（按请求模型解析）', () => {
    mockGetInitialSettings.mockReturnValue(
      providerWith(
        { pricing: { inputMissPerMillion: 5, outputPerMillion: 20 } },
        {
          'deepseek-v4-flash': {
            pricing: { currency: 'CNY', inputMissPerMillion: 0.25, outputPerMillion: 1 },
          },
        },
      ),
    )

    initAdapters()

    expect(deepseekAdapter().getPricing('deepseek-v4-flash')).toEqual({
      currency: 'CNY',
      inputMissPerMillion: 0.25,
      outputPerMillion: 1,
    })
    // 未覆盖的模型回落到 provider 级
    expect(deepseekAdapter().getPricing('deepseek-v4-pro')).toEqual({
      inputMissPerMillion: 5,
      outputPerMillion: 20,
    })
  })

  it('缺少必填费率 / 负数 / 非数字 → 整体丢弃并告警', () => {
    mockGetInitialSettings.mockReturnValue(
      providerWith({ pricing: { inputMissPerMillion: 0.5 } }),
      )

    initAdapters()

    expect(deepseekAdapter().getPricing()).toBeUndefined()
    expect(warnSpy.mock.calls.some(call => String(call[0]).includes('outputPerMillion is required'))).toBe(true)
  })

  it('负数费率 → pricing ignored', () => {
    mockGetInitialSettings.mockReturnValue(
      providerWith({ pricing: { inputMissPerMillion: -1, outputPerMillion: 2 } }),
    )

    initAdapters()

    expect(deepseekAdapter().getPricing()).toBeUndefined()
    expect(warnSpy.mock.calls.some(call => String(call[0]).includes('non-negative number'))).toBe(true)
  })

  it('未知键与非法 currency 丢弃但不阻断其余字段', () => {    mockGetInitialSettings.mockReturnValue(
      providerWith({
        pricing: {
          inputMissPerMillion: 0.5,
          outputPerMillion: 2,
          currency: 123,
          cacheWriteCost: 9,
        },
      }),
    )

    initAdapters()

    expect(deepseekAdapter().getPricing()).toEqual({
      inputMissPerMillion: 0.5,
      outputPerMillion: 2,
    })
    expect(warnSpy.mock.calls.some(call => String(call[0]).includes('cacheWriteCost'))).toBe(true)
    expect(warnSpy.mock.calls.some(call => String(call[0]).includes('currency must be'))).toBe(true)
  })

  // 峰谷档位（A6 补充）：白天单价翻倍，写错必须告警而不是静默按半价算。
  it('合法 tiers + timezone 进入适配器', () => {
    mockGetInitialSettings.mockReturnValue(
      providerWith({
        pricing: {
          currency: 'USD',
          inputMissPerMillion: 0.25,
          inputHitPerMillion: 0.005,
          outputPerMillion: 1,
          timezone: 'Asia/Shanghai',
          tiers: [
            { from: '09:00', to: '12:00', multiplier: 2 },
            { from: '14:00', to: '18:00', multiplier: 2 },
          ],
        },
      }),
    )

    initAdapters()

    expect(deepseekAdapter().getPricing()).toMatchObject({
      timezone: 'Asia/Shanghai',
      tiers: [
        { from: '09:00', to: '12:00', multiplier: 2 },
        { from: '14:00', to: '18:00', multiplier: 2 },
      ],
    })
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('非法档位逐项丢弃，合法项保留；非法 timezone 丢弃并告警', () => {
    mockGetInitialSettings.mockReturnValue(
      providerWith({
        pricing: {
          inputMissPerMillion: 0.25,
          outputPerMillion: 1,
          timezone: 'Mars/Olympus',
          tiers: [
            { from: '09:00', to: '12:00', multiplier: 2 },
            { from: '24:00', to: '26:00', multiplier: 2 },
            { from: '09:00', to: '09:00', multiplier: 2 },
            { from: '14:00', to: '18:00', multiplier: 0 },
            { from: '14:00', to: '18:00', multiplier: 2, timezone: 'Nowhere/Land' },
            { from: '14:00', to: '18:00', multiplier: 2, bogus: true },
          ],
        },
      }),
    )

    initAdapters()

    const pricing = deepseekAdapter().getPricing()!
    expect(pricing.timezone).toBeUndefined()
    // 只有第一项与最后一项（多写一个未知键但本身合法）通过
    expect(pricing.tiers).toEqual([
      { from: '09:00', to: '12:00', multiplier: 2 },
      { from: '14:00', to: '18:00', multiplier: 2 },
    ])
    const warnings = warnSpy.mock.calls.map(call => String(call[0])).join('\n')
    expect(warnings).toContain('timezone must be a valid IANA timezone')
    expect(warnings).toContain('from/to must be "HH:MM"')
    expect(warnings).toContain('from === to')
    expect(warnings).toContain('multiplier must be a positive number')
    expect(warnings).toContain('bogus')
  })

  it('tiers 非数组 → 整块丢弃并告警，basic 价格仍生效', () => {
    mockGetInitialSettings.mockReturnValue(
      providerWith({ pricing: { inputMissPerMillion: 0.25, outputPerMillion: 1, tiers: 'peak' } }),
    )

    initAdapters()

    expect(deepseekAdapter().getPricing()).toEqual({ inputMissPerMillion: 0.25, outputPerMillion: 1 })
    expect(warnSpy.mock.calls.some(call => String(call[0]).includes('tiers must be an array'))).toBe(true)
  })

  it('未配置 pricing 时 getPricing 返回 undefined（成本保持 0）', () => {
    mockGetInitialSettings.mockReturnValue(providerWith({}))

    initAdapters()

    expect(deepseekAdapter().getPricing()).toBeUndefined()
  })
})

// P4：价目来源开关。快照一旦存在就会遮蔽 settings 价，改配置不生效且无提示——
// 所以来源必须可显式切换，且写错值不能静默当成默认值。
describe('adapterConfig.pricingSource（P4）', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    adapterRegistry.reset()
    mockGetInitialSettings.mockReset()
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  it('默认（未配置）→ 快照优先语义', () => {
    mockGetInitialSettings.mockReturnValue(providerWith({}))

    initAdapters()

    expect(deepseekAdapter().getPricingSource()).toBe('snapshot')
  })

  it('priceSource: "config" 原样进入适配器', () => {
    mockGetInitialSettings.mockReturnValue(providerWith({ pricingSource: 'config' }))

    initAdapters()

    expect(deepseekAdapter().getPricingSource()).toBe('config')
  })

  it('非法值 → 告警并回默认 snapshot（不静默接受拼写错误）', () => {
    mockGetInitialSettings.mockReturnValue(providerWith({ pricingSource: 'configure' }))

    initAdapters()

    expect(deepseekAdapter().getPricingSource()).toBe('snapshot')
    expect(
      warnSpy.mock.calls.some(call =>
        String(call[0]).includes('pricingSource must be "snapshot" or "config"'),
      ),
    ).toBe(true)
  })
})
