// tests/scripts/gateway-pricing-verify.test.ts
//
// P2 账单回放（`bun run pricing:verify`）的离线回归：不联网、不发模型请求。
// 两个层次：
//   1. 真实 fixture（`GET /api/log/token` 脱敏样本）配「与账单一致」的快照 → 必须全部 ok；
//      这证明「系数 × 分组 × unit × 档位」这条链能复现网关自己算的钱。
//   2. 合成样本覆盖四种异常态（undecodable / unpriced / no-time / mismatch），
//      以及「峰谷按记录自己的时间判，不按当前时刻」这条最容易写错的规则。
import { describe, expect, it } from 'vitest'
import { readFileSync } from 'node:fs'
import {
  exitCodeFor,
  formatVerifyReport,
  parseVerifyArgs,
  recordTime,
  verifyBills,
} from '../../scripts/gateway-pricing-verify'
import type { PricingSnapshot, SnapshotModel } from '../../src/services/api/protocol/pricing-snapshot'

const model = 'deepseek-v4.1-flash'

/** 与网关账单反推值一致的基础价（谷价）：miss $0.25/M、hit $0.005/M、out $1/M */
const baseEntry: SnapshotModel = {
  source: 'expr',
  currency: 'USD',
  timezone: 'Asia/Shanghai',
  base: { inputMissPerMillion: 0.25, inputHitPerMillion: 0.005, outputPerMillion: 1 },
  tiers: [
    { from: '09:00', to: '12:00', multiplier: 2 },
    { from: '14:00', to: '18:00', multiplier: 2 },
  ],
}

function snapshotWith(entry: SnapshotModel | undefined, models?: Record<string, SnapshotModel>): PricingSnapshot {
  return {
    schemaVersion: 1,
    provider: 'keketoken',
    quotaPerUsd: 500_000,
    models: models ?? (entry ? { [model]: entry } : {}),
  }
}

/**
 * 一条落在峰时的账单：1M 未命中输入、价 1/0.02/4、raw_cost 1e6、quota 250000。
 * quota/raw_cost = 0.25 = 峰(×2) × 分组 0.25 × unit 0.5 —— 与真实账单同口径。
 */
function peakRecord(overrides: Record<string, unknown> = {}): Record<string, unknown> {
  return {
    id: 9001,
    model_name: model,
    prompt_tokens: 1_000_000,
    completion_tokens: 0,
    quota: 250_000,
    // 2026-11-23T02:00:00Z = 北京时间 10:00（峰时窗口内）
    created_at: Date.parse('2026-11-23T02:00:00Z') / 1000,
    other: {
      input_price: 1,
      cache_price: 0.02,
      completion_price: 4,
      cache_tokens: 0,
      raw_cost: 1_000_000,
      matched_tier: 'peak',
    },
    ...overrides,
  }
}

const fixture = JSON.parse(
  readFileSync('tests/fixtures/gateway-billing/keketoken__log_sample.json', 'utf8'),
) as { recordCount: number; records: Record<string, unknown>[] }

describe('真实账单回放（fixture）', () => {
  it('与账单同口径的快照 → 可核对的全部 ok，没有 mismatch', () => {
    const result = verifyBills(fixture.records, snapshotWith(baseEntry))
    // 实测（2026-11-23 样本 100 条）：94 条可核对全 ok，6 条老记录缺 price 字段。
    expect(result.summary.total).toBe(100)
    expect(result.summary.ok).toBe(94)
    expect(result.summary.mismatch).toBe(0)
    expect(result.summary.unpriced).toBe(0)
    expect(result.summary.undecodable).toBe(6)
    expect(result.rows.filter(row => row.status === 'undecodable').map(row => row.id)).toEqual([
      '3774124',
      '3773708',
      '3773706',
      '3773705',
      '3773703',
      '3773693',
    ])
  })

  it('基础价翻倍 → 全部 mismatch，并指出是哪个分量错', () => {
    const doubled: SnapshotModel = {
      ...baseEntry,
      base: { inputMissPerMillion: 0.5, inputHitPerMillion: 0.01, outputPerMillion: 2 },
    }
    const result = verifyBills(fixture.records, snapshotWith(doubled))
    expect(result.summary.mismatch).toBe(94)
    const miss = result.rows.find(row => row.status === 'mismatch')!.drift.find(d => d.component === 'miss')!
    // 快照（含档位）应是账单推算值的 2 倍。精度只到 1e-5：账单推算那边用的是
    // quota/raw_cost（quota 是取整值），本身带取整噪声。
    expect(miss.expected).toBeCloseTo(miss.implied * 2, 3)
  })

  it('容差可调：把容差放很宽就不再报 mismatch', () => {
    const doubled: SnapshotModel = {
      ...baseEntry,
      base: { inputMissPerMillion: 0.5, inputHitPerMillion: 0.01, outputPerMillion: 2 },
    }
    const result = verifyBills(fixture.records, snapshotWith(doubled), { tolerancePct: 200 })
    expect(result.summary.mismatch).toBe(0)
    expect(result.summary.ok).toBe(94)
  })
})

describe('峰谷判定按记录自己的时间', () => {
  it('峰时记录（北京时间 10:00）套 ×2 档位后与原账单一致', () => {
    const result = verifyBills([peakRecord()], snapshotWith(baseEntry))
    expect(result.rows[0]!.status).toBe('ok')
    expect(result.rows[0]!.predictedQuota).toBeCloseTo(250_000, 3)
  })

  it('同一条账单挪到谷时（北京时间 03:00）→ 预测只剩一半，判 mismatch', () => {
    const offpeak: Record<string, unknown> = peakRecord({
      created_at: Date.parse('2026-11-22T19:00:00Z') / 1000, // 北京时间 03:00
    })
    const result = verifyBills([offpeak], snapshotWith(baseEntry))
    expect(result.rows[0]!.status).toBe('mismatch')
    expect(result.rows[0]!.predictedQuota).toBeCloseTo(125_000, 3)
    expect(result.rows[0]!.deviationPct).toBeCloseTo(-50, 6)
  })

  it('没有档位信息时按单倍价（不假装有峰谷）', () => {
    const flat: SnapshotModel = { ...baseEntry, tiers: undefined }
    const result = verifyBills([peakRecord()], snapshotWith(flat))
    expect(result.rows[0]!.status).toBe('mismatch')
    expect(result.rows[0]!.predictedQuota).toBeCloseTo(125_000, 3)
  })
})

describe('异常态', () => {
  it('模型不在快照里 → unpriced，提示去 sync', () => {
    const result = verifyBills([peakRecord()], snapshotWith(undefined, {}))
    expect(result.rows[0]!.status).toBe('unpriced')
    expect(result.rows[0]!.note).toMatch(/pricing:sync/)
  })

  it('缺 price/raw_cost 的老记录 → undecodable（不猜成 0 成本的 ok）', () => {
    const record = peakRecord({ other: {} })
    const result = verifyBills([record], snapshotWith(baseEntry))
    expect(result.rows[0]!.status).toBe('undecodable')
  })

  it('没有时间且没给 now → no-time（不拿当前时刻冒充账单时间）', () => {
    const record = peakRecord({ created_at: undefined })
    const result = verifyBills([record], snapshotWith(baseEntry))
    expect(result.rows[0]!.status).toBe('no-time')
  })

  it('没有时间但给了 now → 用 now 兜底', () => {
    const record = peakRecord({ created_at: undefined })
    const result = verifyBills([record], snapshotWith(baseEntry), {
      now: new Date('2026-11-23T02:00:00Z'),
    })
    expect(result.rows[0]!.status).toBe('ok')
  })

  it('模型名带 `[1m]` 窗口后缀时也能匹配快照', () => {
    const result = verifyBills([peakRecord({ model_name: `${model}[1m]` })], snapshotWith(baseEntry))
    expect(result.rows[0]!.status).toBe('ok')
  })
})

describe('recordTime', () => {
  it('接受 unix 秒、毫秒与 ISO 字符串', () => {
    expect(recordTime({ created_at: 1_800_000_000 })!.toISOString()).toBe(
      new Date(1_800_000_000_000).toISOString(),
    )
    expect(recordTime({ created_at: 1_800_000_000_000 })!.toISOString()).toBe(
      new Date(1_800_000_000_000).toISOString(),
    )
    expect(recordTime({ created_at: '2026-11-23T02:00:00Z' })!.toISOString()).toBe(
      '2026-11-23T02:00:00.000Z',
    )
  })

  it('缺失或非法时返回 undefined', () => {
    expect(recordTime({})).toBeUndefined()
    expect(recordTime({ created_at: 0 })).toBeUndefined()
    expect(recordTime({ created_at: 'not-a-date' })).toBeUndefined()
  })
})

describe('parseVerifyArgs', () => {
  it('未给 --provider 时留空（交给 settings.activeProvider 解析，不写死名字）', () => {
    expect(parseVerifyArgs([])).toMatchObject({
      provider: undefined,
      json: false,
      strict: false,
      tolerancePct: 0.5,
    })
  })

  it('读取显式参数', () => {
    expect(
      parseVerifyArgs(['--provider', 'other', '--tolerance', '2', '--json', '--strict']),
    ).toMatchObject({ provider: 'other', tolerancePct: 2, json: true, strict: true })
  })

  it('非法容差回落 0.5（不把 NaN 当容差）', () => {
    expect(parseVerifyArgs(['--tolerance', 'abc']).tolerancePct).toBe(0.5)
    expect(parseVerifyArgs(['--tolerance', '-1']).tolerancePct).toBe(0.5)
  })
})

describe('exitCodeFor', () => {
  const clean = verifyBills([peakRecord()], snapshotWith(baseEntry))
  const broken = verifyBills([peakRecord()], snapshotWith(undefined, {}))

  it('全部一致 → 0', () => {
    expect(exitCodeFor(clean, false)).toBe(0)
    expect(exitCodeFor(clean, true)).toBe(0)
  })

  it('有 mismatch → 1', () => {
    const mismatched = verifyBills(
      [peakRecord()],
      snapshotWith({ ...baseEntry, tiers: undefined }),
    )
    expect(exitCodeFor(mismatched, false)).toBe(1)
  })

  it('unpriced 只在 --strict 下算失败', () => {
    expect(exitCodeFor(broken, false)).toBe(0)
    expect(exitCodeFor(broken, true)).toBe(1)
  })
})

describe('formatVerifyReport', () => {
  it('全一致时给出摘要与结论行', () => {
    const result = verifyBills([peakRecord()], snapshotWith(baseEntry))
    const text = formatVerifyReport(result, { provider: 'keketoken', bills: 1 })
    expect(text).toMatch(/ok 1/)
    expect(text).toMatch(/全部一致/)
  })

  it('有 mismatch 时列出逐分量对比（快照 vs 账单推算）', () => {
    const result = verifyBills([peakRecord()], snapshotWith({ ...baseEntry, tiers: undefined }))
    const text = formatVerifyReport(result, { provider: 'keketoken', bills: 1 })
    expect(text).toMatch(/✗ #9001/)
    expect(text).toMatch(/-50\.0%/)
    expect(text).toMatch(/miss 快照 \$/)
    expect(text).not.toMatch(/全部一致/)
  })
})
