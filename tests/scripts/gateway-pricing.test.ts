// tests/scripts/gateway-pricing.test.ts
//
// 取价链路（`bun run pricing:sync` 的纯函数部分）离线回归：真实接口快照 + 真实账单，
// 不联网、不发模型请求。断言的是**这条链能复现网关自己算的钱**：
//   /api/pricing 的 billing_expr ─┐
//   /api/ratio_config 的倍率     ─┼→ buildModel → 快照 → verifyBills → 账单 quota
//   /api/log/token 的账单        ─┘            （学 unit、分组倍率）
// 任一层改口径（表达式结构、分组倍率、折扣层）这条用例会红。
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import { buildModel, learnUnits, modelsInUse, readGroup } from '../../scripts/gateway-pricing'
import { DEFAULT_QUOTA_PER_USD, verifyBills } from '../../scripts/gateway-pricing-verify'
import type { PricingSnapshot, SnapshotModel } from '../../src/services/api/protocol/pricing-snapshot'

type Fixture<T> = { schemaVersion: number; source: string; capturedAt: string; note: string; data: T }

const bills = JSON.parse(
  readFileSync('tests/fixtures/gateway-billing/keketoken__log_sample.json', 'utf8'),
) as { recordCount: number; records: Record<string, unknown>[] }
const pricing = JSON.parse(
  readFileSync('tests/fixtures/gateway-pricing/keketoken__pricing.json', 'utf8'),
) as Fixture<Record<string, unknown>[]>
const ratio = JSON.parse(
  readFileSync('tests/fixtures/gateway-pricing/keketoken__ratio_config.json', 'utf8'),
) as Fixture<{
  model_ratio: Record<string, number>
  completion_ratio: Record<string, number>
  cache_ratio: Record<string, number>
  model_price: Record<string, number>
  group_ratio: Record<string, number>
  user_group_ratio: Record<string, number>
}>

const records = bills.records
const ratioConfig = ratio.data
const pricingByModel = new Map(
  pricing.data
    .filter(entry => typeof entry.model_name === 'string')
    .map(entry => [entry.model_name as string, entry]),
)

function build(model: string) {
  return buildModel({
    model,
    pricing: pricingByModel.get(model),
    ratioConfig,
    groupRatio: readGroup(records).ratio,
    units: learnUnits(records, ratioConfig, readGroup(records).ratio),
  })
}

function snapshotFrom(entries: Record<string, SnapshotModel>): PricingSnapshot {
  return {
    schemaVersion: 1,
    provider: 'keketoken',
    quotaPerUsd: DEFAULT_QUOTA_PER_USD,
    models: entries,
  }
}

describe('fixture 自身可用', () => {
  it('两个接口与账单样本都在，且账单是同一批模型', () => {
    expect(pricing.data.length).toBe(2)
    expect(records.length).toBe(100)
    expect(new Set(records.map(r => r.model_name))).toEqual(new Set(['deepseek-v4.1-flash']))
  })
})

describe('分组与折扣层（从账单学）', () => {
  const group = readGroup(records)
  const units = learnUnits(records, ratioConfig, group.ratio)

  it('分组名取自账单 use_group，倍率取 group_ratio 中位', () => {
    expect(group.name).toBe('deepseek')
    expect(group.ratio).toBeCloseTo(0.25, 6)
  })

  it('tiered_expr 的 unit ≈ 0.5（= quota/raw_cost ÷ 分组倍率）', () => {
    expect(units.tiered_expr!.unit).toBeCloseTo(0.5, 3)
    expect(units.tiered_expr!.samples).toBe(94)
  })

  it('没有经典倍率样本时不编一个（ratio 路径留空，由缺省值兜底）', () => {
    expect(units.ratio).toBeUndefined()
  })
})

describe('buildModel：分档表达式（deepseek）', () => {
  const result = build('deepseek-v4.1-flash')

  it('解析出峰谷两套价：谷价作 base，峰时用档位 ×2', () => {
    if ('reason' in result) throw new Error(result.reason)
    const base = result.entry.base
    expect(base.inputMissPerMillion).toBeCloseTo(0.25, 4)
    expect(base.inputHitPerMillion!).toBeCloseTo(0.005, 4)
    expect(base.outputPerMillion).toBeCloseTo(1, 4)
    expect(result.entry.timezone).toBe('Asia/Shanghai')
    expect(result.entry.tiers).toEqual([
      { from: '09:00', to: '12:00', multiplier: 2 },
      { from: '14:00', to: '18:00', multiplier: 2 },
    ])
  })

  it('calibration 记录 unit 与样本数（偏了要能被发现）', () => {
    if ('reason' in result) throw new Error(result.reason)
    expect(result.entry.calibration).toMatchObject({ billingMode: 'tiered_expr', derived: false })
    expect(result.entry.calibration!.unit).toBeCloseTo(0.5, 3)
    expect(result.entry.calibration!.samples).toBe(94)
  })
})

describe('buildModel：经典倍率（glm）', () => {
  const result = build('glm-5.3-flash')

  it('用 ratio_config 的倍率算出账单实测过的三个价', () => {
    if ('reason' in result) throw new Error(result.reason)
    const base = result.entry.base
    // 文档 §4.10 的账单反推值：miss $0.20/M、hit $0.0575/M、out $0.70/M
    expect(base.inputMissPerMillion).toBeCloseTo(0.2, 4)
    expect(base.inputHitPerMillion!).toBeCloseTo(0.0575, 4)
    expect(base.outputPerMillion).toBeCloseTo(0.7, 4)
    expect(result.entry.tiers).toBeUndefined()
  })

  it('无该模式样本时标 derived（借用缺省 unit，不跨 mode 借实测值）', () => {
    if ('reason' in result) throw new Error(result.reason)
    expect(result.entry.calibration).toMatchObject({ billingMode: 'ratio', derived: true })
    expect(result.entry.calibration!.unit).toBe(1)
  })
})

describe('标定即回放（sync 写文件前的自检）', () => {
  it('刚生成的快照能重算全部可核对账单，0 mismatch', () => {
    const entries: Record<string, SnapshotModel> = {}
    for (const model of ['deepseek-v4.1-flash', 'glm-5.3-flash']) {
      const result = build(model)
      if ('reason' in result) throw new Error(result.reason)
      entries[model] = result.entry
    }
    const result = verifyBills(records, snapshotFrom(entries))
    expect(result.summary).toMatchObject({ total: 100, ok: 94, mismatch: 0, unpriced: 0 })
  })

  it('unit 学错模式（拿 1.0 当折扣层）会立刻变成 mismatch —— 这就是自检要拦的错', () => {
    const wrong = build('deepseek-v4.1-flash')
    if ('reason' in wrong) throw new Error(wrong.reason)
    const doubled: SnapshotModel = {
      ...wrong.entry,
      base: {
        inputMissPerMillion: wrong.entry.base.inputMissPerMillion * 2,
        inputHitPerMillion: wrong.entry.base.inputHitPerMillion! * 2,
        outputPerMillion: wrong.entry.base.outputPerMillion * 2,
      },
    }
    const result = verifyBills(records, snapshotFrom({ 'deepseek-v4.1-flash': doubled }))
    expect(result.summary.mismatch).toBe(94)
  })
})

// P-A：`len` 长度分档。数据来自 `gpt-6.1-sol__len_tier.json`——**不是采集来的账单**，而是按
// 真实 `billing_expr` + 分组倍率（0.25）+ unit（0.5）手工推出的两条记录（上游 502/503，
// 拿不到真实账单）。它验的是**链路**（解析 → 快照 → 回放）而不是网关口径。
const gptFixture = JSON.parse(
  readFileSync('tests/fixtures/gateway-pricing/gpt-6.1-sol__len_tier.json', 'utf8'),
) as {
  data: {
    model: string
    groupRatio: number
    units: Record<string, { unit: number; samples: number }>
    pricing: Record<string, unknown>
    bills: Record<string, unknown>[]
  }
}

/** 边界两侧：272000 走常规档、272001 走超长档（价格翻倍） */
const GPT_PRICING_ENTRY = gptFixture.data.pricing
const GPT_BILLS = gptFixture.data.bills

function buildGpt(units = gptFixture.data.units) {
  return buildModel({
    model: gptFixture.data.model,
    pricing: GPT_PRICING_ENTRY,
    ratioConfig,
    groupRatio: gptFixture.data.groupRatio,
    units,
  })
}

describe('buildModel：按长度分档（P-A）', () => {
  const result = buildGpt()

  it('常规档进 base、超长档进 lengthTiers（与文档 §7.1 的配置价同口径）', () => {
    if ('reason' in result) throw new Error(result.reason)
    expect(result.entry.base).toMatchObject({
      inputMissPerMillion: 0.5,
      inputHitPerMillion: 0.025,
      outputPerMillion: 2.5,
      cacheWritePerMillion: 0.625,
    })
    expect(result.entry.tiers).toBeUndefined()
    expect(result.entry.lengthTiers).toEqual([
      {
        aboveTokens: 272000,
        inputMissPerMillion: 1,
        inputHitPerMillion: 0.05,
        outputPerMillion: 3.75,
        cacheWritePerMillion: 1.25,
      },
    ])
    expect(result.note).toContain('长度档')
  })
})

describe('标定即回放：长度档必须让边界两侧都能重算', () => {
  it('带 lengthTiers → 272000 与 272001 都 ok（0 mismatch）', () => {
    const built = buildGpt()
    if ('reason' in built) throw new Error(built.reason)
    const result = verifyBills(GPT_BILLS, snapshotFrom({ 'gpt-6.1-sol': built.entry }))
    expect(result.summary).toMatchObject({ total: 2, ok: 2, mismatch: 0, unpriced: 0 })
    expect(result.rows.map(row => row.tier)).toEqual(['0_272k', '272k_plus'])
  })

  it('丢掉 lengthTiers（这就是修复前的样子）→ 超长请求被低估，回放立刻变 mismatch', () => {
    const built = buildGpt()
    if ('reason' in built) throw new Error(built.reason)
    const { lengthTiers: _omitted, ...withoutLengthTiers } = built.entry
    const result = verifyBills(GPT_BILLS, snapshotFrom({ 'gpt-6.1-sol': withoutLengthTiers }))
    expect(result.summary).toMatchObject({ total: 2, ok: 1, mismatch: 1 })
    expect(result.rows.find(row => row.tier === '272k_plus')!.deviationPct).toBeLessThan(-40)
  })
})

describe('modelsInUse', () => {
  it('收集 model / defaultModels / 带 MODEL 的 env，并去掉窗口后缀', () => {
    expect(
      modelsInUse({
        model: 'glm-5.3-flash',
        defaultModels: { haiku: 'glm-5.3-flash[1m]' },
        env: { ANTHROPIC_MODEL: 'glm-5.3-flash', ANTHROPIC_API_KEY: 'sk-not-a-model' },
      }),
    ).toEqual(['glm-5.3-flash'])
  })

  it('provider 缺失时返回空数组（不崩）', () => {
    expect(modelsInUse(undefined)).toEqual([])
  })
})
