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

describe('parseBillingExpr（无法表达的情况必须显式拒绝）', () => {
  it('按长度分档（len）→ unsupported，不猜', () => {
    const parsed = parseBillingExpr(GPT_EXPR)
    expect(parsed.supported).toBe(false)
    if (parsed.supported) throw new Error('期望拒绝')
    expect(parsed.reason).toContain('len')
  })

  it('两个分支不是统一倍数 → unsupported', () => {
    const parsed = parseBillingExpr(
      'hour("UTC") >= 9 && hour() < 12 ? tier("a", p * 2 + c * 8) : tier("b", p * 1 + c * 5)',
    )
    expect(parsed.supported).toBe(false)
  })

  it('有 two branch 但没有可识别的 hour 窗口 → unsupported', () => {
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
