// tests/utils/modelCost.pricing.test.ts
//
// A6：provider 价格表（每百万 token）如何进入成本计算。
// 关键断言：
// - anthropic 路径不受影响（仍走内置 MODEL_COSTS）
// - 非 anthropic 且未配置 pricing → 零成本（既有行为）
// - 配置 pricing 后 miss/hit/creation/output 四档各自取对应费率
// - 币种符号跟随配置（仅影响显示）
import { describe, it, expect, vi, beforeEach } from 'vitest'

vi.mock('src/services/api/protocol/registry.js', () => ({
  getCurrentAdapter: vi.fn(),
  resolveActiveProviderName: vi.fn(() => null),
}))

// 价目快照：默认「读不到快照」，需要验证优先级的用例再改。
const mockSnapshotAdapterPricing = vi.fn<() => { inputMissPerMillion: number; outputPerMillion: number } | undefined>(
  () => undefined,
)
// P4：过期提示需要看快照的 fetchedAt；默认「没有快照文件」
const mockLoadSnapshot = vi.fn<() => { fetchedAt?: string } | undefined>(() => undefined)
vi.mock('src/services/api/protocol/pricing-snapshot.js', () => ({
  snapshotAdapterPricing: (...args: unknown[]) => mockSnapshotAdapterPricing(...(args as [])),
  loadSnapshot: (...args: unknown[]) => mockLoadSnapshot(...(args as [])),
  SNAPSHOT_STALE_DAYS: 7,
}))

// 峰谷倍率：默认不注入档位（返回 1）；需要验证"倍率生效"的用例再改。
// 注意：**只**替换分时倍率——长度档（`resolvePricingRates` / `selectLengthTier`）走真件，
// 否则用例只能证明 fake 与 fake 一致。
const mockResolvePricingMultiplier = vi.fn(() => 1)
vi.mock('src/services/api/protocol/pricing-tiers.js', async () => {
  const actual = await vi.importActual<
    typeof import('src/services/api/protocol/pricing-tiers.js')
  >('src/services/api/protocol/pricing-tiers.js')
  return {
    ...actual,
    resolvePricingMultiplier: () => mockResolvePricingMultiplier(),
  }
})

import { getCurrentAdapter, resolveActiveProviderName } from 'src/services/api/protocol/registry'
import {
  COST_TIER_3_15,
  calculateUSDCost,
  getCostCurrencyCode,
  getCostCurrencySymbol,
  getModelCosts,
  isSamePricing,
  pricingToModelCosts,
  resetPricingWarningsForTests,
} from '../../src/utils/modelCost'
import { CLAUDE_SONNET_4_6_CONFIG } from '../../src/utils/model/configs'
import { firstPartyNameToCanonical } from '../../src/utils/model/model'

const mockGetCurrentAdapter = vi.mocked(getCurrentAdapter)
const mockResolveActiveProviderName = vi.mocked(resolveActiveProviderName)

const SONNET = firstPartyNameToCanonical(CLAUDE_SONNET_4_6_CONFIG.firstParty)

function usageOf(parts: {
  miss?: number
  hit?: number
  creation?: number
  output?: number
}): {
  input_tokens: number
  output_tokens: number
  cache_read_input_tokens?: number
  cache_creation_input_tokens?: number
} {
  return {
    input_tokens: parts.miss ?? 0,
    output_tokens: parts.output ?? 0,
    ...(parts.hit !== undefined ? { cache_read_input_tokens: parts.hit } : {}),
    ...(parts.creation !== undefined ? { cache_creation_input_tokens: parts.creation } : {}),
  }
}

beforeEach(() => {
  mockGetCurrentAdapter.mockReset()
  mockResolvePricingMultiplier.mockReset()
  mockResolvePricingMultiplier.mockReturnValue(1)
  mockSnapshotAdapterPricing.mockReset()
  mockSnapshotAdapterPricing.mockReturnValue(undefined)
  mockLoadSnapshot.mockReset()
  mockLoadSnapshot.mockReturnValue(undefined)
  mockResolveActiveProviderName.mockReset()
  mockResolveActiveProviderName.mockReturnValue(null)
  resetPricingWarningsForTests()
})

describe('pricingToModelCosts', () => {
  it('per-million 数值直接透传给 ModelCosts（不再换算单位）', () => {
    expect(
      pricingToModelCosts({
        inputMissPerMillion: 0.5,
        inputHitPerMillion: 0.01,
        outputPerMillion: 2,
        cacheWritePerMillion: 1,
      }),
    ).toEqual({
      inputTokens: 0.5,
      outputTokens: 2,
      promptCacheReadTokens: 0.01,
      promptCacheWriteTokens: 1,
      webSearchRequests: 0,
    })
  })

  it('缺省 hit 费率按 miss 计（保守），缺省写入费率为 0', () => {
    const costs = pricingToModelCosts({ inputMissPerMillion: 0.5, outputPerMillion: 2 })
    expect(costs.promptCacheReadTokens).toBe(0.5)
    expect(costs.promptCacheWriteTokens).toBe(0)
  })

  it('峰谷倍率同时放大四档（含缺省值）', () => {
    expect(
      pricingToModelCosts(
        { inputMissPerMillion: 0.25, inputHitPerMillion: 0.005, outputPerMillion: 1 },
        2,
      ),
    ).toEqual({
      inputTokens: 0.5,
      outputTokens: 2,
      promptCacheReadTokens: 0.01,
      promptCacheWriteTokens: 0,
      webSearchRequests: 0,
    })
  })

  it('长度档：不传 promptTokens → 只用基础价（向后兼容，与加档位前逐位相同）', () => {
    const withTiers = pricingToModelCosts({
      inputMissPerMillion: 0.5,
      outputPerMillion: 2.5,
      lengthTiers: [{ aboveTokens: 272000, inputMissPerMillion: 1, outputPerMillion: 3.75 }],
    })
    const without = pricingToModelCosts({ inputMissPerMillion: 0.5, outputPerMillion: 2.5 })
    expect(withTiers).toEqual(without)
  })

  it('长度档：prompt > aboveTokens → 四档单价换成档位价（再乘分时倍率）', () => {
    const pricing = {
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
    expect(pricingToModelCosts(pricing, 1, 272000)).toEqual({
      inputTokens: 0.5,
      outputTokens: 2.5,
      promptCacheReadTokens: 0.025,
      promptCacheWriteTokens: 0.625,
      webSearchRequests: 0,
    })
    expect(pricingToModelCosts(pricing, 1, 272001)).toEqual({
      inputTokens: 1,
      outputTokens: 3.75,
      promptCacheReadTokens: 0.05,
      promptCacheWriteTokens: 1.25,
      webSearchRequests: 0,
    })
    // 两个维度正交：先选长度档，再乘倍率
    expect(pricingToModelCosts(pricing, 2, 272001).inputTokens).toBe(2)
  })
})

describe('getModelCosts / calculateUSDCost', () => {
  it('anthropic 路径保持内置定价（不受 pricing 影响）', () => {
    mockGetCurrentAdapter.mockReturnValue({ protocolType: 'anthropic' } as never)

    expect(getModelCosts(SONNET, usageOf({ miss: 1 }) as never)).toEqual(COST_TIER_3_15)
    // 1M 输入 × $3/M
    expect(calculateUSDCost(SONNET, usageOf({ miss: 1_000_000 }) as never)).toBeCloseTo(3, 10)
  })

  it('非 anthropic 且未配置 pricing → 零成本（既有行为不变）', () => {
    mockGetCurrentAdapter.mockReturnValue({ protocolType: 'openai-compatible' } as never)

    expect(calculateUSDCost('deepseek-v4-flash', usageOf({ miss: 1_000_000, output: 1_000_000 }) as never)).toBe(0)
  })

  it('配置 pricing 后按 miss/hit/creation/output 四档分别计价', () => {
    mockGetCurrentAdapter.mockReturnValue({
      protocolType: 'openai-compatible',
      getPricing: () => ({
        currency: 'CNY',
        inputMissPerMillion: 0.5,
        inputHitPerMillion: 0.01,
        outputPerMillion: 2,
        cacheWritePerMillion: 0,
      }),
    } as never)

    const cost = calculateUSDCost(
      'deepseek-v4-flash',
      usageOf({ miss: 1_000_000, hit: 1_000_000, output: 1_000_000 }) as never,
    )
    // 0.5 + 0.01 + 2
    expect(cost).toBeCloseTo(2.51, 10)
  })

  it('per-model 价格表优先于 provider 级（由 adapter.getPricing(model) 解析）', () => {
    const getPricing = vi.fn((model?: string) =>
      model === 'fast-model'
        ? { inputMissPerMillion: 1, outputPerMillion: 4 }
        : { inputMissPerMillion: 10, outputPerMillion: 40 },
    )
    mockGetCurrentAdapter.mockReturnValue({ protocolType: 'openai-compatible', getPricing } as never)

    expect(calculateUSDCost('fast-model', usageOf({ miss: 1_000_000 }) as never)).toBeCloseTo(1, 10)
    expect(calculateUSDCost('slow-model', usageOf({ miss: 1_000_000 }) as never)).toBeCloseTo(10, 10)
    expect(getPricing).toHaveBeenCalledWith('fast-model')
  })

  it('峰谷倍率按当前时刻生效（白天 peak ×2）', () => {
    mockGetCurrentAdapter.mockReturnValue({
      getPricing: () => ({
        currency: 'USD',
        inputMissPerMillion: 0.25,
        inputHitPerMillion: 0.005,
        outputPerMillion: 1,
        timezone: 'Asia/Shanghai',
        tiers: [{ from: '09:00', to: '12:00', multiplier: 2 }],
      }),
    } as never)

    expect(calculateUSDCost('deepseek-v4.1-flash', usageOf({ miss: 1_000_000 }) as never)).toBeCloseTo(0.25, 10)

    mockResolvePricingMultiplier.mockReturnValue(2)
    expect(calculateUSDCost('deepseek-v4.1-flash', usageOf({ miss: 1_000_000 }) as never)).toBeCloseTo(0.5, 10)
    expect(
      calculateUSDCost('deepseek-v4.1-flash', usageOf({ hit: 1_000_000, output: 1_000_000 }) as never),
    ).toBeCloseTo(0.01 + 2, 10)
  })

  it('长度档按 usage 的 prompt 总量判档（272000 → base，272001 → 超长档）', () => {
    mockGetCurrentAdapter.mockReturnValue({
      protocolType: 'openai-compatible',
      getPricing: () => ({
        currency: 'USD',
        inputMissPerMillion: 0.5,
        inputHitPerMillion: 0.025,
        outputPerMillion: 2.5,
        lengthTiers: [{ aboveTokens: 272000, inputMissPerMillion: 1, outputPerMillion: 5 }],
      }),
    } as never)

    // 200k miss + 72k hit = 272000 prompt → base
    expect(
      calculateUSDCost('gpt-6.1-sol', usageOf({ miss: 200_000, hit: 72_000 }) as never),
    ).toBeCloseTo(0.2 * 0.5 + 0.072 * 0.025, 10)
    // +1 token 就跳过阈值 → 超长档
    expect(
      calculateUSDCost('gpt-6.1-sol', usageOf({ miss: 200_000, hit: 72_001 }) as never),
    ).toBeCloseTo(0.2 * 1 + 0.072001 * 1, 10)
  })

  it('长度档的 prompt 长度与计价同口径（历史镜像记录不双算）', () => {
    mockGetCurrentAdapter.mockReturnValue({
      protocolType: 'openai-compatible',
      getPricing: () => ({
        inputMissPerMillion: 0.5,
        outputPerMillion: 2.5,
        lengthTiers: [{ aboveTokens: 272000, inputMissPerMillion: 1, outputPerMillion: 5 }],
      }),
    } as never)
    // 网关双写残留：input 与 cache_creation 精确相等且无真实写入 → 去重后 prompt = 300k
    const cost = calculateUSDCost(
      'gpt-6.1-sol',
      usageOf({ miss: 300_000, creation: 300_000 }) as never,
    )
    expect(cost).toBeCloseTo(0.3 * 1, 10)
  })

  it('长度档 × 分时倍率同时生效（两个维度正交）', () => {
    mockGetCurrentAdapter.mockReturnValue({
      protocolType: 'openai-compatible',
      getPricing: () => ({
        inputMissPerMillion: 0.25,
        outputPerMillion: 1,
        timezone: 'Asia/Shanghai',
        tiers: [{ from: '00:00', to: '23:59', multiplier: 2 }],
        lengthTiers: [{ aboveTokens: 1000, inputMissPerMillion: 1, outputPerMillion: 4 }],
      }),
    } as never)

    // 1000 prompt → base；1001 → 档位价（此用例倍率默认 1）
    expect(calculateUSDCost('m', usageOf({ miss: 1000 }) as never)).toBeCloseTo(0.00025, 10)
    expect(calculateUSDCost('m', usageOf({ miss: 1001 }) as never)).toBeCloseTo(0.001001, 10)

    // 分时倍率叠在长度档上：先选档位价，再 ×2
    mockResolvePricingMultiplier.mockReturnValue(2)
    expect(calculateUSDCost('m', usageOf({ miss: 1001 }) as never)).toBeCloseTo(0.002002, 10)
    // 未超过阈值时同样 ×2（同一时刻的倍率不改选档结果）
    expect(calculateUSDCost('m', usageOf({ miss: 1000 }) as never)).toBeCloseTo(0.0005, 10)
  })

  it('快照优先于 settings：同一模型快照有价就用快照', () => {
    mockResolveActiveProviderName.mockReturnValue('keketoken')
    mockSnapshotAdapterPricing.mockReturnValue({ inputMissPerMillion: 0.25, outputPerMillion: 1 })
    mockGetCurrentAdapter.mockReturnValue({
      protocolType: 'openai-compatible',
      getPricing: () => ({ inputMissPerMillion: 9, outputPerMillion: 9 }),
    } as never)

    expect(
      calculateUSDCost('deepseek-v4.1-flash', usageOf({ miss: 1_000_000 }) as never),
    ).toBeCloseTo(0.25, 10)
    // 快照按 settings 里的 provider 名查（adapter.providerName 是常量，永远对不上文件名）
    expect(mockSnapshotAdapterPricing).toHaveBeenCalledWith('keketoken', 'deepseek-v4.1-flash')
  })

  it('快照里没有该模型 → 回落 settings；两处都没有 → 0（不猜），并提示一次', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    mockResolveActiveProviderName.mockReturnValue('keketoken')
    mockSnapshotAdapterPricing.mockReturnValue(undefined)
    mockGetCurrentAdapter.mockReturnValue({
      protocolType: 'openai-compatible',
      getPricing: (model?: string) =>
        model === 'glm-5.3-flash'
          ? { inputMissPerMillion: 0.2, outputPerMillion: 0.7 }
          : undefined,
    } as never)

    expect(calculateUSDCost('glm-5.3-flash', usageOf({ miss: 1_000_000 }) as never)).toBeCloseTo(0.2, 10)
    expect(calculateUSDCost('unknown-model', usageOf({ miss: 1_000_000 }) as never)).toBe(0)
    expect(calculateUSDCost('unknown-model', usageOf({ miss: 1_000_000 }) as never)).toBe(0)

    // 有价的那次不提示；无价的模型提示恰好一次，且给出两条下一步
    expect(warnSpy).toHaveBeenCalledTimes(1)
    const message = String(warnSpy.mock.calls[0]![0])
    expect(message).toMatch(/没有价格来源/)
    expect(message).toMatch(/pricing:sync/)
    expect(message).toMatch(/adapterConfig\.pricing/)
    warnSpy.mockRestore()
  })
})

describe('价目来源开关与可见性（P4）', () => {
  let warnSpy: ReturnType<typeof vi.spyOn>

  beforeEach(() => {
    warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
  })

  afterEach(() => {
    warnSpy.mockRestore()
  })

  function adapterWith(options: {
    getPricing?: (model?: string) => unknown
    getPricingSource?: () => 'snapshot' | 'config'
  }) {
    return {
      protocolType: 'openai-compatible',
      ...(options.getPricing ? { getPricing: options.getPricing } : {}),
      ...(options.getPricingSource ? { getPricingSource: options.getPricingSource } : {}),
    } as never
  }

  it("pricingSource: 'config' → 只用 settings 价，且根本不查快照", () => {
    mockResolveActiveProviderName.mockReturnValue('keketoken')
    mockSnapshotAdapterPricing.mockReturnValue({ inputMissPerMillion: 0.25, outputPerMillion: 1 })
    mockGetCurrentAdapter.mockReturnValue(
      adapterWith({
        getPricing: () => ({ inputMissPerMillion: 9, outputPerMillion: 9 }),
        getPricingSource: () => 'config',
      }),
    )

    expect(calculateUSDCost('deepseek-v4.1-flash', usageOf({ miss: 1_000_000 }) as never)).toBeCloseTo(9, 10)
    expect(mockSnapshotAdapterPricing).not.toHaveBeenCalled()
    // 没走快照 → 不需要遮蔽/过期提示
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('默认（无开关）仍是快照优先：旧适配器不实现 getPricingSource 也不报错', () => {
    mockResolveActiveProviderName.mockReturnValue('keketoken')
    mockSnapshotAdapterPricing.mockReturnValue({ inputMissPerMillion: 0.25, outputPerMillion: 1 })
    mockGetCurrentAdapter.mockReturnValue(adapterWith({ getPricing: () => ({ inputMissPerMillion: 9, outputPerMillion: 9 }) }))

    expect(calculateUSDCost('deepseek-v4.1-flash', usageOf({ miss: 1_000_000 }) as never)).toBeCloseTo(0.25, 10)
  })

  it('快照遮蔽了 settings 价 → 提示一次，并指出逃生口的写法', () => {
    mockResolveActiveProviderName.mockReturnValue('keketoken')
    mockSnapshotAdapterPricing.mockReturnValue({ inputMissPerMillion: 0.25, outputPerMillion: 1 })
    mockGetCurrentAdapter.mockReturnValue(adapterWith({ getPricing: () => ({ inputMissPerMillion: 9, outputPerMillion: 9 }) }))

    calculateUSDCost('deepseek-v4.1-flash', usageOf({ miss: 1_000_000 }) as never)
    calculateUSDCost('deepseek-v4.1-flash', usageOf({ miss: 1_000_000 }) as never)

    expect(warnSpy).toHaveBeenCalledTimes(1)
    const message = String(warnSpy.mock.calls[0]![0])
    expect(message).toMatch(/被网关快照覆盖/)
    expect(message).toMatch(/pricingSource = "config"/)
  })

  it('快照与配置价**一致**（仅在标定噪声内）→ 不提示，不算遮蔽', () => {
    // 这就是本机真实情况：settings 写 0.25/0.005/1.0，快照标定出 0.249998/0.005/0.999993
    // （unit 学的是 quota/raw_cost 中位数，quota 是取整值 → 8e-6 噪声，**不是浮点误差**）
    mockResolveActiveProviderName.mockReturnValue('keketoken')
    mockSnapshotAdapterPricing.mockReturnValue({
      currency: 'USD',
      inputMissPerMillion: 0.249998,
      inputHitPerMillion: 0.005,
      outputPerMillion: 0.999993,
      timezone: 'Asia/Shanghai',
      tiers: [
        { from: '09:00', to: '12:00', multiplier: 2 },
        { from: '14:00', to: '18:00', multiplier: 2 },
      ],
    })
    mockGetCurrentAdapter.mockReturnValue(
      adapterWith({
        getPricing: () => ({
          currency: 'USD',
          inputMissPerMillion: 0.25,
          inputHitPerMillion: 0.005,
          outputPerMillion: 1.0,
          timezone: 'Asia/Shanghai',
          tiers: [
            { from: '09:00', to: '12:00', multiplier: 2 },
            { from: '14:00', to: '18:00', multiplier: 2 },
          ],
        }),
      }),
    )

    calculateUSDCost('deepseek-v4.1-flash', usageOf({ miss: 1_000_000 }) as never)
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('快照与配置价**真的不同**→ 提示里给出两边数字', () => {
    mockResolveActiveProviderName.mockReturnValue('keketoken')
    mockSnapshotAdapterPricing.mockReturnValue({ inputMissPerMillion: 0.2, outputPerMillion: 0.7 })
    mockGetCurrentAdapter.mockReturnValue(
      adapterWith({ getPricing: () => ({ inputMissPerMillion: 0.25, outputPerMillion: 1 }) }),
    )

    calculateUSDCost('glm-5.3-flash', usageOf({ miss: 1_000_000 }) as never)
    const message = String(warnSpy.mock.calls[0]![0])
    expect(message).toMatch(/配置 miss \$0\.25 \/ hit \$0\.25 \/ out \$1/)
    expect(message).toMatch(/快照 miss \$0\.2 \/ hit \$0\.2 \/ out \$0\.7/)
  })

  it('只有快照、没配置价 → 不算「被遮蔽」，不提示', () => {
    mockResolveActiveProviderName.mockReturnValue('keketoken')
    mockSnapshotAdapterPricing.mockReturnValue({ inputMissPerMillion: 0.25, outputPerMillion: 1 })
    mockGetCurrentAdapter.mockReturnValue(adapterWith({}))

    calculateUSDCost('deepseek-v4.1-flash', usageOf({ miss: 1_000_000 }) as never)
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('快照过期 → 提示一次并给出刷新命令（不失效，继续用旧价）', () => {
    mockResolveActiveProviderName.mockReturnValue('keketoken')
    mockSnapshotAdapterPricing.mockReturnValue({ inputMissPerMillion: 0.25, outputPerMillion: 1 })
    mockLoadSnapshot.mockReturnValue({
      fetchedAt: new Date(Date.now() - 9 * 86_400_000).toISOString(),
    })
    mockGetCurrentAdapter.mockReturnValue(adapterWith({}))

    expect(calculateUSDCost('deepseek-v4.1-flash', usageOf({ miss: 1_000_000 }) as never)).toBeCloseTo(0.25, 10)
    expect(warnSpy).toHaveBeenCalledTimes(1)
    expect(String(warnSpy.mock.calls[0]![0])).toMatch(/未刷新[\s\S]*pricing:sync/)
  })

  it('快照新鲜（1 天）→ 不提示', () => {
    mockResolveActiveProviderName.mockReturnValue('keketoken')
    mockSnapshotAdapterPricing.mockReturnValue({ inputMissPerMillion: 0.25, outputPerMillion: 1 })
    mockLoadSnapshot.mockReturnValue({
      fetchedAt: new Date(Date.now() - 86_400_000).toISOString(),
    })
    mockGetCurrentAdapter.mockReturnValue(adapterWith({}))

    calculateUSDCost('deepseek-v4.1-flash', usageOf({ miss: 1_000_000 }) as never)
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('快照没时间戳 → 不猜年龄，不提示', () => {
    mockResolveActiveProviderName.mockReturnValue('keketoken')
    mockSnapshotAdapterPricing.mockReturnValue({ inputMissPerMillion: 0.25, outputPerMillion: 1 })
    mockLoadSnapshot.mockReturnValue({})
    mockGetCurrentAdapter.mockReturnValue(adapterWith({}))

    calculateUSDCost('deepseek-v4.1-flash', usageOf({ miss: 1_000_000 }) as never)
    expect(warnSpy).not.toHaveBeenCalled()
  })
})

describe('getCostCurrencySymbol', () => {
  it('未配置价格表时显示 $', () => {
    mockGetCurrentAdapter.mockReturnValue({ protocolType: 'anthropic' } as never)
    expect(getCostCurrencySymbol()).toBe('$')
  })

  it('CNY → ¥，未知币种显示代码', () => {
    mockGetCurrentAdapter.mockReturnValue({
      protocolType: 'openai-compatible',
      getPricing: () => ({ currency: 'CNY', inputMissPerMillion: 0.5, outputPerMillion: 2 }),
    } as never)
    expect(getCostCurrencySymbol()).toBe('¥')
    expect(getCostCurrencyCode()).toBe('CNY')

    mockGetCurrentAdapter.mockReturnValue({
      protocolType: 'openai-compatible',
      getPricing: () => ({ currency: 'HKD', inputMissPerMillion: 0.5, outputPerMillion: 2 }),
    } as never)
    expect(getCostCurrencySymbol()).toBe('HKD ')
  })

  it('registry 不可用时不抛错，回退 $', () => {
    mockGetCurrentAdapter.mockImplementation(() => {
      throw new Error('no settings')
    })
    expect(getCostCurrencySymbol()).toBe('$')
  })
})

// 遮蔽判定的容差到底该多宽：这不是「差不多就行」的随意取整，两侧都有实测依据。
describe('isSamePricing（遮蔽判定容差）', () => {
  const base = {
    currency: 'USD',
    inputMissPerMillion: 0.25,
    inputHitPerMillion: 0.005,
    outputPerMillion: 1,
  }

  it('真实标定噪声（0.25 → 0.249998，8e-6）视为相同', () => {
    // unit 来自 quota/raw_cost 中位数，quota 是取整值；fp64 精度是 2e-16，与此无关
    expect(isSamePricing(base, { ...base, inputMissPerMillion: 0.249998 })).toBe(true)
    expect(isSamePricing(base, { ...base, outputPerMillion: 0.999993 })).toBe(true)
  })

  it('0.1% 以内视为相同，超出则不同（边界在 1e-3）', () => {
    expect(isSamePricing(base, { ...base, inputMissPerMillion: 0.25 * 1.0009 })).toBe(true)
    expect(isSamePricing(base, { ...base, inputMissPerMillion: 0.25 * 1.002 })).toBe(false)
  })

  it('hit 缺省 = miss（与计价口径一致），不算差异', () => {
    const { inputHitPerMillion: _omit, ...withoutHit } = base
    expect(isSamePricing(base, withoutHit)).toBe(false)
    expect(
      isSamePricing(withoutHit, { ...withoutHit, inputHitPerMillion: withoutHit.inputMissPerMillion }),
    ).toBe(true)
  })

  it('档位不同就是不同（错档位一样会算错价）', () => {
    const withTiers = { ...base, tiers: [{ from: '09:00', to: '12:00', multiplier: 2 }] }
    expect(isSamePricing(withTiers, base)).toBe(false)
    expect(isSamePricing(withTiers, { ...base, tiers: [{ from: '09:00', to: '12:00', multiplier: 3 }] })).toBe(
      false,
    )
    // 顺序无关
    const two = (a: string, b: string) => ({ ...base, tiers: [{ from: a, to: b, multiplier: 2 }] })
    expect(
      isSamePricing(
        { ...base, tiers: [{ from: '09:00', to: '12:00', multiplier: 2 }, { from: '14:00', to: '18:00', multiplier: 2 }] },
        { ...base, tiers: [{ from: '14:00', to: '18:00', multiplier: 2 }, { from: '09:00', to: '12:00', multiplier: 2 }] },
      ),
    ).toBe(true)
    expect(isSamePricing(two('09:00', '12:00'), base)).toBe(false)
  })

  it('长度档不同就是不同（错档位一样会算错价）', () => {
    const withLength = {
      ...base,
      lengthTiers: [{ aboveTokens: 272000, inputMissPerMillion: 0.5, outputPerMillion: 2 }],
    }
    expect(isSamePricing(withLength, base)).toBe(false)
    expect(
      isSamePricing(withLength, {
        ...base,
        lengthTiers: [{ aboveTokens: 272000, inputMissPerMillion: 1, outputPerMillion: 4 }],
      }),
    ).toBe(false)
    // 阈值不同也是不同
    expect(
      isSamePricing(withLength, {
        ...base,
        lengthTiers: [{ aboveTokens: 1000, inputMissPerMillion: 0.5, outputPerMillion: 2 }],
      }),
    ).toBe(false)
    // 顺序无关，且 hit 缺省 = miss 口径一致视为相同
    expect(
      isSamePricing(withLength, {
        ...base,
        lengthTiers: [
          {
            aboveTokens: 272000,
            inputMissPerMillion: 0.5,
            inputHitPerMillion: 0.5,
            outputPerMillion: 2,
            cacheWritePerMillion: 0,
          },
        ],
      }),
    ).toBe(true)
  })

  it('时区不同就是不同（同样的 09:00 在不同时区不是同一个窗口）', () => {
    expect(isSamePricing({ ...base, timezone: 'Asia/Shanghai' }, base)).toBe(false)
  })

  it('币种不同就是不同（数字口径不同）', () => {
    expect(isSamePricing(base, { ...base, currency: 'CNY' })).toBe(false)
    // 缺省 USD
    expect(isSamePricing(base, { ...base, currency: undefined })).toBe(true)
  })
})
