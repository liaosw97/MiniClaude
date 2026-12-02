// tests/services/api/protocol/billing-expr.test.ts
//
// 解析网关 billing_expr → 基础价 + 分时倍率。表达式取自真实 `/api/pricing` 返回，
// 原样保留换行与空格，避免"测试用的是整理过的假表达式"。
import { describe, expect, it } from 'vitest'
import {
  parseBillingExpr,
  ratioToCoefs,
} from 'src/services/api/protocol/billing-expr'

const DEEPSEEK_EXPR =
  '((hour("Asia/Shanghai") >= 9 && hour("Asia/Shanghai") < 12) || (hour("Asia/Shanghai") >= 14 && hour("Asia/Shanghai") < 18))\n  ? tier("peak", p * 2.0 + c * 8.0 + cr * 0.04)\n  : tier("offpeak", p * 1.0 + c * 4.0 + cr * 0.02)'

const GPT_EXPR =
  'len <= 272000 ? tier("0_272k", p * 2 + c * 10 + cr * 0.1 + cc * 2.5) : tier("272k_plus", p * 4 + c * 15 + cr * 0.2 + cc * 5)'

describe('parseBillingExpr（分时档位）', () => {
  it('deepseek：两个 peak 窗口 + 基础价取 else 分支', () => {
    const parsed = parseBillingExpr(DEEPSEEK_EXPR)
    expect(parsed).toMatchObject({
      supported: true,
      dimension: 'hour',
      timezone: 'Asia/Shanghai',
      baseName: 'offpeak',
      peakName: 'peak',
      multiplier: 2,
      windows: [
        { from: '09:00', to: '12:00' },
        { from: '14:00', to: '18:00' },
      ],
    })
    if (!parsed.supported) throw new Error('期望解析成功')
    // 基础价 = offpeak（p*1.0 + c*4.0 + cr*0.02）
    expect(parsed.base).toEqual({ p: 1, c: 4, cr: 0.02, cc: 0 })
    expect(parsed.peak).toEqual({ p: 2, c: 8, cr: 0.04, cc: 0 })
  })

  it('条件里第二个 hour() 省略时区也能认（实测表达式就是这样）', () => {
    const parsed = parseBillingExpr(
      '(hour("Asia/Shanghai") >= 9 && hour() < 12) ? tier("peak", p * 2 + c * 8) : tier("offpeak", p * 1 + c * 4)',
    )
    if (!parsed.supported) throw new Error(`期望解析成功：${parsed.reason}`)
    expect(parsed.timezone).toBe('Asia/Shanghai')
    expect(parsed.windows).toEqual([{ from: '09:00', to: '12:00' }])
  })
})

describe('parseBillingExpr（按长度分档）', () => {
  it('gpt-6.1-sol：`len <= 272000` → 常规价进 base，超长分支进 above', () => {
    const parsed = parseBillingExpr(GPT_EXPR)
    if (!parsed.supported) throw new Error(`期望解析成功：${parsed.reason}`)
    expect(parsed.dimension).toBe('len')
    expect(parsed.aboveTokens).toBe(272000)
    expect(parsed.windows).toEqual([])
    expect(parsed.baseName).toBe('0_272k')
    expect(parsed.aboveName).toBe('272k_plus')
    // 方向约定：base = 条件成立分支（常规价），above = `promptTokens > aboveTokens`
    expect(parsed.base).toEqual({ p: 2, c: 10, cr: 0.1, cc: 2.5 })
    expect(parsed.above).toEqual({ p: 4, c: 15, cr: 0.2, cc: 5 })
  })

  it('`len < N` → aboveTokens = N-1（两边都不重叠、不漏）', () => {
    const parsed = parseBillingExpr(
      'len < 300 ? tier("a", p * 2 + c * 6) : tier("b", p * 4 + c * 12)',
    )
    if (!parsed.supported) throw new Error(`期望解析成功：${parsed.reason}`)
    expect(parsed.dimension).toBe('len')
    expect(parsed.aboveTokens).toBe(299)
    expect(parsed.base).toEqual({ p: 2, c: 6, cr: 0, cc: 0 })
    expect(parsed.above).toEqual({ p: 4, c: 12, cr: 0, cc: 0 })
  })

  it('带括号包裹的 len 条件也认', () => {
    const parsed = parseBillingExpr(
      '(len <= 1000) ? tier("a", p * 1 + c * 2) : tier("b", p * 2 + c * 4)',
    )
    if (!parsed.supported) throw new Error(`期望解析成功：${parsed.reason}`)
    expect(parsed.aboveTokens).toBe(1000)
  })

  it('三个分支（多长度档）→ unsupported（不猜）', () => {
    const parsed = parseBillingExpr(
      'len <= 272000 ? tier("a", p * 2 + c * 4) : len <= 1000000 ? tier("b", p * 3 + c * 6) : tier("c", p * 4 + c * 8)',
    )
    expect(parsed.supported).toBe(false)
  })
})

describe('parseBillingExpr（无法表达的情况必须显式拒绝）', () => {
  it('`len > N` 方向（常规价落在偏贵一侧）→ unsupported', () => {
    const parsed = parseBillingExpr(
      'len > 272000 ? tier("a", p * 4 + c * 15) : tier("b", p * 2 + c * 10)',
    )
    expect(parsed.supported).toBe(false)
    if (parsed.supported) throw new Error('期望拒绝')
    expect(parsed.reason).toContain('len')
  })

  it('len 与其它操作数混在一个条件里 → unsupported', () => {
    const parsed = parseBillingExpr(
      'len <= 272000 && hour("UTC") >= 9 ? tier("a", p * 2 + c * 4) : tier("b", p * 1 + c * 2)',
    )
    expect(parsed.supported).toBe(false)
  })

  it('两个分支不是统一倍数 → unsupported', () => {
    const parsed = parseBillingExpr(
      'hour("UTC") >= 9 && hour() < 12 ? tier("a", p * 2 + c * 8) : tier("b", p * 1 + c * 5)',
    )
    expect(parsed.supported).toBe(false)
  })

  it('有 two branch 但没有可识别的 hour/len 条件 → unsupported', () => {
    const parsed = parseBillingExpr('weekday() ? tier("a", p * 2) : tier("b", p * 1)')
    expect(parsed.supported).toBe(false)
    if (parsed.supported) throw new Error('期望拒绝')
    expect(parsed.reason).toContain('hour()')
  })

  it('单一 tier 调用 → dimension none', () => {
    const parsed = parseBillingExpr('tier("flat", p * 1.5 + c * 6)')
    if (!parsed.supported) throw new Error(`期望解析成功：${parsed.reason}`)
    expect(parsed.dimension).toBe('none')
    expect(parsed.base).toEqual({ p: 1.5, c: 6, cr: 0, cc: 0 })
    expect(parsed.windows).toEqual([])
  })

  it('空/垃圾输入 → unsupported', () => {
    expect(parseBillingExpr('').supported).toBe(false)
    expect(parseBillingExpr(null).supported).toBe(false)
    expect(parseBillingExpr('tier("x"').supported).toBe(false)
    expect(parseBillingExpr('no tiers here').supported).toBe(false)
  })
})

describe('ratioToCoefs（经典倍率模型）', () => {
  it('glm-5.3-flash 的三个倍率 → 四档系数', () => {
    expect(
      ratioToCoefs({ modelRatio: 0.4, completionRatio: 3.5, cacheRatio: 0.2875 }),
    ).toEqual({ p: 0.4, c: 1.4, cr: 0.115, cc: 0 })
  })

  it('缺 cacheRatio 时按 model_ratio 兜底（命中不比未命中便宜，保守）', () => {
    expect(ratioToCoefs({ modelRatio: 1, completionRatio: 5 })).toEqual({
      p: 1,
      c: 5,
      cr: 1,
      cc: 0,
    })
  })

  it('有 create_cache_ratio 时给缓存写入价', () => {
    expect(ratioToCoefs({ modelRatio: 1, completionRatio: 5, createCacheRatio: 1.25 }).cc).toBe(1.25)
  })
})
