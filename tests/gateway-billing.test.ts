// tests/gateway-billing.test.ts
//
// 网关逐请求账单（E3）回归。fixture 是 `GET /api/log/token` 的真实返回（已脱敏），
// 见 scripts/gateway-billing.ts。这里断言的是**能复现网关自己算的钱**：
// raw_cost 由日志自带的 price 字段逐条复算必须零误差，quota 只允许取整偏差。
// 若网关改了计费口径，这个用例会红——比看文档里的费率表可靠。
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  decodeBillRecord,
  redactBillingRecord,
  summarizeBills,
} from '../scripts/gateway-billing'

type Fixture = {
  recordCount: number
  records: unknown[]
}

const fixture: Fixture = JSON.parse(
  readFileSync('tests/fixtures/gateway-billing/keketoken__log_sample.json', 'utf8'),
)
const records = fixture.records as Array<Record<string, unknown>>
const bills = records
  .map(record => decodeBillRecord(record))
  .filter((bill): bill is NonNullable<typeof bill> => bill !== undefined)

describe('网关逐请求账单解码', () => {
  it('样本足够（否则下面的断言会空跑）', () => {
    expect(fixture.recordCount).toBeGreaterThanOrEqual(50)
    expect(bills.length).toBeGreaterThanOrEqual(50)
  })

  it('raw_cost = 未命中×input + 命中×cache + 输出×completion，逐条零误差', () => {
    for (const bill of bills) {
      expect(bill.missTokens).toBe(bill.promptTokens - bill.cacheTokens)
      // 网关自己算的 raw_cost 与用同一批 price 字段复算的值必须一致。
      expect(Math.abs(bill.rawCostPredicted - bill.rawCost)).toBeLessThan(1e-6)
    }
  })

  it('quota = round(raw_cost × 实测倍率)，只允许取整偏差', () => {
    const summary = summarizeBills(bills)
    expect(summary.maxRoundingResidual).toBeLessThanOrEqual(1)
    // 2026-11-23 实测：offpeak + 渠道分组后倍率 0.125（价格字段里看不出这层，
    // 只能从 quota/raw_cost 反推，所以这里断言实测值而不是推导值）。
    expect(summary.multiplier).toBeGreaterThan(0.124)
    expect(summary.multiplier).toBeLessThan(0.126)
  })

  it('命中价 : 未命中价 = 1 : 50（A1 的计费口径）', () => {
    const summary = summarizeBills(bills)
    expect(summary.prices).toEqual({ input: 1, cache: 0.02, completion: 4 })
    expect(summary.hitToMissRatio).toBe(50)
  })

  it('有效单价（含倍率，500000 quota = $1）落在 $0.25/$0.005/$1 每百万', () => {
    const summary = summarizeBills(bills)
    const effective = summary.effectivePricesPerMillion!
    expect(effective.miss).toBeCloseTo(0.25, 3)
    expect(effective.hit).toBeCloseTo(0.005, 4)
    expect(effective.completion).toBeCloseTo(1, 2)
  })

  it('缓存命中确实按命中价结算（高命中记录的实付远低于同规模全未命中）', () => {
    const byPrompt = [...bills]
      .filter(bill => bill.promptTokens > 150_000)
      .sort((a, b) => a.cacheTokens - b.cacheTokens)
    expect(byPrompt.length).toBeGreaterThanOrEqual(2)
    const lowestHit = byPrompt[0]!
    const highestHit = byPrompt[byPrompt.length - 1]!
    expect(highestHit.cacheTokens).toBeGreaterThan(lowestHit.cacheTokens * 5)
    // 命中越多，实付越低（token 规模相近的前提下）
    expect(highestHit.quota).toBeLessThan(lowestHit.quota)
  })

  it('字段不全的老记录返回 undefined，不拿估算值冒充账单', () => {
    expect(decodeBillRecord({ prompt_tokens: 100, quota: 5 })).toBeUndefined()
    expect(decodeBillRecord({})).toBeUndefined()
    expect(decodeBillRecord(null)).toBeUndefined()
    // quota 为 0（失败请求）也不参与单价统计
    expect(
      decodeBillRecord({
        prompt_tokens: 10,
        completion_tokens: 1,
        quota: 0,
        other: { input_price: 1, cache_price: 0.02, completion_price: 4, raw_cost: 10 },
      }),
    ).toBeUndefined()
  })
})

describe('账单日志脱敏', () => {
  it('落盘前删除标识字段与可指认到人的时间戳', () => {
    const sample = records[0]!
    const redacted = redactBillingRecord(sample)
    for (const key of [
      'username',
      'token_name',
      'ip',
      'user_id',
      'token_id',
      'channel_id',
      'channel_name',
    ]) {
      expect(redacted).not.toHaveProperty(key)
    }
    expect(redacted.other).toBeTypeOf('object')
    const other = redacted.other as Record<string, unknown>
    expect(other).not.toHaveProperty('worker_request_start_at')
    expect(other).not.toHaveProperty('frt')
    // 账单字段必须保留，否则脱敏过度会让证据失效
    expect(other.cache_tokens).toBeTypeOf('number')
    expect(other.input_price).toBeTypeOf('number')
  })
})
