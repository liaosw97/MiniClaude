import { describe, it, expect, vi } from 'vitest'
import { updateUsage } from 'src/services/api/claude'
import { EMPTY_USAGE } from 'src/services/api/emptyUsage'
import { calculateUSDCost } from 'src/utils/modelCost'

// getModelCosts 对非 Anthropic 适配器返回 0 成本（OpenAI/DeepSeek 路径设计决定）；
// 缓存单价测试需在 anthropic 协议环境下验证 tokensToUSDCost 的补算逻辑。
vi.mock('src/services/api/protocol/registry.js', () => ({
  getCurrentAdapter: () => ({ protocolType: 'anthropic' }),
}))

describe('updateUsage 守卫语义（R3/R6）', () => {
  it('全缓存命中：input=0 被 >0 守卫丢弃，cache_read 单独接受', () => {
    const base = { ...EMPTY_USAGE }
    const r = updateUsage(base, {
      input_tokens: 0,
      output_tokens: 100,
      cache_read_input_tokens: 2000,
    } as any)
    expect(r.input_tokens).toBe(0)
    expect(r.cache_read_input_tokens).toBe(2000)
    expect(r.output_tokens).toBe(100)
  })

  it('output=0 不覆盖旧值（R3 回归）', () => {
    const base = { ...EMPTY_USAGE, output_tokens: 50 }
    const r = updateUsage(base, { input_tokens: 100, output_tokens: 0 } as any)
    expect(r.output_tokens).toBe(50)
    expect(r.input_tokens).toBe(100)
  })

  it('正常正数覆盖', () => {
    const base = { ...EMPTY_USAGE }
    const r = updateUsage(base, {
      input_tokens: 60,
      output_tokens: 30,
      cache_read_input_tokens: 40,
    } as any)
    expect(r.input_tokens).toBe(60)
    expect(r.output_tokens).toBe(30)
    expect(r.cache_read_input_tokens).toBe(40)
  })

  it('partUsage undefined 保留原值（R2 省略 usage 分支）', () => {
    const base = { ...EMPTY_USAGE, input_tokens: 100 }
    const r = updateUsage(base, undefined)
    expect(r.input_tokens).toBe(100)
    expect(r).toEqual({ ...EMPTY_USAGE, input_tokens: 100 })
  })

  it('R7 OpenAI 模式：全缓存命中 input=0 是真实值，直接覆盖（不保留旧值）', () => {
    const base = { ...EMPTY_USAGE, input_tokens: 500 }
    const r = updateUsage(
      base,
      { input_tokens: 0, output_tokens: 100, cache_read_input_tokens: 2000 } as any,
      { openaiCompatible: true },
    )
    expect(r.input_tokens).toBe(0)
    expect(r.cache_read_input_tokens).toBe(2000)
    expect(r.output_tokens).toBe(100)
  })

  it('R7 OpenAI 模式：undefined 字段保留旧值（缺失不覆盖）', () => {
    const base = { ...EMPTY_USAGE, input_tokens: 500, cache_read_input_tokens: 1500 }
    const r = updateUsage(
      base,
      { input_tokens: 300, output_tokens: 50 } as any, // 无 cache_read
      { openaiCompatible: true },
    )
    expect(r.input_tokens).toBe(300)
    expect(r.cache_read_input_tokens).toBe(1500)
  })

  it('R7 Anthropic 模式（默认）：input=0 视为未提供，保留旧值', () => {
    const base = { ...EMPTY_USAGE, input_tokens: 500 }
    const r = updateUsage(base, { input_tokens: 0, output_tokens: 100 } as any)
    expect(r.input_tokens).toBe(500)
    expect(r.output_tokens).toBe(100)
  })
})

describe('calculateUSDCost 缓存单价（R1 语义）', () => {
  it('缓存命中按 cacheRead 低价计费，不再按 input 全价双重计费', () => {
    // R1 前语义：input 含全部缓存（1000 tokens 全部按 input 价）
    const before = calculateUSDCost('claude-sonnet-4-20250514', {
      input_tokens: 1000,
      output_tokens: 0,
    })
    // R1 后语义：input 不含缓存（600）+ cache_read 单独（400）
    const after = calculateUSDCost('claude-sonnet-4-20250514', {
      input_tokens: 600,
      output_tokens: 0,
      cache_read_input_tokens: 400,
    })
    // 缓存 token 从 input 价降到 cacheRead 价 → R1 后成本更低
    expect(after).toBeLessThan(before)
    // Sonnet 价：$3 input / $0.3 cacheRead per Mtok
    expect(after).toBeCloseTo((600 * 3 + 400 * 0.3) / 1e6, 10)
    expect(before).toBeCloseTo((1000 * 3) / 1e6, 10)
  })

  it('cache_creation 单独计费（缓存写入价）', () => {
    const withWrite = calculateUSDCost('claude-sonnet-4-20250514', {
      input_tokens: 600,
      output_tokens: 0,
      cache_creation_input_tokens: 400,
    })
    const without = calculateUSDCost('claude-sonnet-4-20250514', {
      input_tokens: 600,
      output_tokens: 0,
    })
    // Sonnet 缓存写价 $3.75/Mtok
    expect(withWrite - without).toBeCloseTo((400 * 3.75) / 1e6, 10)
  })
})
