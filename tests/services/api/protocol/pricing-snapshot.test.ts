// tests/services/api/protocol/pricing-snapshot.test.ts
//
// 价目快照（`bun run pricing:sync` 的产物）如何被读成单价。
// 关键断言：
// - 合法快照 → AdapterPricing（含档位、时区、币种缺省 USD）
// - 坏条目逐项丢弃：非法 HH:MM / multiplier <= 0 / 非法时区 / 负价 / 未知 source
// - 模型名带 `[1m]` 后缀时退到裸名匹配
// - 文件不存在 → undefined（不抛），且按路径 memoize
//
// 为什么要这些用例：快照是「从接口取价」的唯一入口，静默读错就会按错价显示成本，
// 而这正是价格表要解决的问题本身。
import { describe, expect, it } from 'vitest'
import {
  loadSnapshot,
  parseSnapshot,
  snapshotAdapterPricing,
  snapshotPath,
} from 'src/services/api/protocol/pricing-snapshot'

const VALID = {
  schemaVersion: 1,
  provider: 'keketoken',
  host: 'api.keketoken.com',
  fetchedAt: '2026-11-23T03:31:17.956Z',
  quotaPerUsd: 500_000,
  group: { name: 'deepseek', ratio: 0.25 },
  models: {
    'deepseek-v4.1-flash': {
      source: 'expr',
      currency: 'USD',
      timezone: 'Asia/Shanghai',
      base: { inputMissPerMillion: 0.25, inputHitPerMillion: 0.005, outputPerMillion: 1 },
      tiers: [
        { from: '09:00', to: '12:00', multiplier: 2 },
        { from: '14:00', to: '18:00', multiplier: 2 },
      ],
      calibration: { billingMode: 'tiered_expr', unit: 0.5, samples: 100 },
    },
    'glm-5.3-flash': {
      source: 'ratio',
      base: { inputMissPerMillion: 0.2, inputHitPerMillion: 0.0575, outputPerMillion: 0.7 },
    },
  },
}

describe('parseSnapshot', () => {
  it('合法快照 → 模型与分组都保留', () => {
    const snapshot = parseSnapshot(VALID)
    expect(snapshot?.provider).toBe('keketoken')
    expect(snapshot?.quotaPerUsd).toBe(500_000)
    expect(snapshot?.group).toEqual({ name: 'deepseek', ratio: 0.25 })
    expect(Object.keys(snapshot?.models ?? {})).toEqual(['deepseek-v4.1-flash', 'glm-5.3-flash'])
    expect(snapshot?.models['deepseek-v4.1-flash']?.tiers).toHaveLength(2)
    expect(snapshot?.models['deepseek-v4.1-flash']?.calibration?.unit).toBe(0.5)
  })

  it('schemaVersion 不符 / models 缺失 → 整块拒收', () => {
    expect(parseSnapshot({ ...VALID, schemaVersion: 2 })).toBeUndefined()
    expect(parseSnapshot({ ...VALID, models: undefined })).toBeUndefined()
    expect(parseSnapshot(null)).toBeUndefined()
    expect(parseSnapshot('not-an-object')).toBeUndefined()
  })

  it('坏模型逐条丢弃，好模型仍可用', () => {
    const snapshot = parseSnapshot({
      ...VALID,
      models: {
        'no-output': { source: 'expr', base: { inputMissPerMillion: 1 } },
        negative: {
          source: 'expr',
          base: { inputMissPerMillion: -1, outputPerMillion: 1 },
        },
        'bad-source': { source: 'guess', base: { inputMissPerMillion: 1, outputPerMillion: 1 } },
        'string-price': { source: 'expr', base: { inputMissPerMillion: '1', outputPerMillion: 1 } },
        good: { source: 'expr', base: { inputMissPerMillion: 1, outputPerMillion: 2 } },
      },
    })
    expect(Object.keys(snapshot?.models ?? {})).toEqual(['good'])
  })

  it('坏档位只丢档位，基础价仍生效（不静默按错价算）', () => {
    const snapshot = parseSnapshot({
      ...VALID,
      models: {
        model: {
          source: 'expr',
          base: { inputMissPerMillion: 1, outputPerMillion: 2 },
          tiers: [
            { from: '9:00', to: '12:00', multiplier: 2 }, // 必须两位小时
            { from: '09:00', to: '09:00', multiplier: 2 }, // 空窗口
            { from: '09:00', to: '12:00', multiplier: 0 }, // 倍率必须 > 0
            { from: '09:00', to: '12:00', multiplier: 2, timezone: 'Mars/Olympus' }, // 非法时区
            { from: '14:00', to: '18:00', multiplier: 2 }, // 唯一合法的一条
          ],
        },
      },
    })
    expect(snapshot?.models.model?.tiers).toEqual([{ from: '14:00', to: '18:00', multiplier: 2 }])
    expect(snapshot?.models.model?.base.inputMissPerMillion).toBe(1)
  })

  it('全部档位非法 → 档位整块丢弃，基础价不变', () => {
    const snapshot = parseSnapshot({
      ...VALID,
      models: {
        model: {
          source: 'expr',
          base: { inputMissPerMillion: 1, outputPerMillion: 2 },
          tiers: [{ from: 'nope', to: 'nope', multiplier: 2 }],
        },
      },
    })
    expect(snapshot?.models.model?.tiers).toBeUndefined()
    expect(snapshot?.models.model?.base.outputPerMillion).toBe(2)
  })

  it('长度档：合法项保留并按阈值升序，坏项逐条丢弃', () => {
    const snapshot = parseSnapshot({
      ...VALID,
      models: {
        model: {
          source: 'expr',
          base: { inputMissPerMillion: 0.5, inputHitPerMillion: 0.025, outputPerMillion: 2.5 },
          lengthTiers: [
            { aboveTokens: 1_000_000, inputMissPerMillion: 2, outputPerMillion: 5 },
            {
              aboveTokens: 272000,
              inputMissPerMillion: 1,
              inputHitPerMillion: 0.05,
              outputPerMillion: 3.75,
              cacheWritePerMillion: 1.25,
            },
            { aboveTokens: 1.5, inputMissPerMillion: 1, outputPerMillion: 3 }, // 非整数
            { aboveTokens: 100, outputPerMillion: 3 }, // 缺 miss
            { aboveTokens: 100, inputMissPerMillion: 1, outputPerMillion: -1 }, // 负价
            { aboveTokens: 1_000_000, inputMissPerMillion: 9, outputPerMillion: 9 }, // 阈值重复
            'nope',
          ],
        },
      },
    })
    expect(snapshot?.models.model?.lengthTiers).toEqual([
      {
        aboveTokens: 272000,
        inputMissPerMillion: 1,
        inputHitPerMillion: 0.05,
        outputPerMillion: 3.75,
        cacheWritePerMillion: 1.25,
      },
      { aboveTokens: 1_000_000, inputMissPerMillion: 2, outputPerMillion: 5 },
    ])
    expect(snapshot?.models.model?.base.inputMissPerMillion).toBe(0.5)
  })

  it('没有 lengthTiers 的旧快照照常读（向后兼容）', () => {
    const snapshot = parseSnapshot(VALID)
    expect(snapshot?.models['deepseek-v4.1-flash']?.lengthTiers).toBeUndefined()
  })
})

describe('snapshotAdapterPricing', () => {
  const snapshot = parseSnapshot(VALID)

  it('精确命中 → AdapterPricing（含档位与时区）', () => {
    expect(snapshotAdapterPricing('keketoken', 'deepseek-v4.1-flash', { snapshot })).toEqual({
      currency: 'USD',
      inputMissPerMillion: 0.25,
      inputHitPerMillion: 0.005,
      outputPerMillion: 1,
      timezone: 'Asia/Shanghai',
      tiers: [
        { from: '09:00', to: '12:00', multiplier: 2 },
        { from: '14:00', to: '18:00', multiplier: 2 },
      ],
    })
  })

  it('没写 currency 时缺省 USD（避免按未知币种符号显示）', () => {
    expect(snapshotAdapterPricing('keketoken', 'glm-5.3-flash', { snapshot })?.currency).toBe('USD')
  })

  it('模型名带 [1m] 之类的窗口后缀 → 退到裸名匹配', () => {
    expect(
      snapshotAdapterPricing('keketoken', 'deepseek-v4.1-flash[1m]', { snapshot })
        ?.inputMissPerMillion,
    ).toBe(0.25)
  })

  it('快照里没有的模型 → undefined（调用方回落 settings）', () => {
    expect(snapshotAdapterPricing('keketoken', 'gpt-6.1-sol', { snapshot })).toBeUndefined()
  })

  it('长度档透传给 AdapterPricing（与分时档位共存）', () => {
    const withLength = parseSnapshot({
      ...VALID,
      models: {
        'gpt-6.1-sol': {
          source: 'expr',
          currency: 'USD',
          base: { inputMissPerMillion: 0.5, inputHitPerMillion: 0.025, outputPerMillion: 2.5 },
          lengthTiers: [{ aboveTokens: 272000, inputMissPerMillion: 1, outputPerMillion: 3.75 }],
        },
      },
    })
    expect(
      snapshotAdapterPricing('keketoken', 'gpt-6.1-sol', { snapshot: withLength })?.lengthTiers,
    ).toEqual([{ aboveTokens: 272000, inputMissPerMillion: 1, outputPerMillion: 3.75 }])
  })

  it('没有快照 → undefined（不抛，不猜）', () => {
    expect(snapshotAdapterPricing('no-such-provider-xyz', 'deepseek-v4.1-flash')).toBeUndefined()
  })
})

describe('loadSnapshot / snapshotPath', () => {
  it('路径按 provider 名生成，非字母数字替换为下划线', () => {
    expect(snapshotPath('keketoken').endsWith('keketoken.json')).toBe(true)
    expect(snapshotPath('my provider/x').endsWith('my_provider_x.json')).toBe(true)
  })

  it('文件不存在 → undefined，且结果按路径缓存（同一次运行不重复读盘）', () => {
    const first = loadSnapshot('no-such-provider-xyz')
    expect(first).toBeUndefined()
    expect(loadSnapshot('no-such-provider-xyz')).toBe(first)
  })
})
