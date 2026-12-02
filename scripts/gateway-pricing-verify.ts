// MiniClaude/scripts/gateway-pricing-verify.ts
//
// `bun run pricing:verify`：拿最近 100 条网关账单回放快照价格，核对「预测 vs 实际」。
//
// 为什么需要它：快照的价格是「接口系数 × 分组 × 折扣层(unit)」算出来的，任一层变了
// （网关调价、换分组、折扣层调整、节假日规则）都不会有通知。没有回放核对，成本显示
// 会安静地错下去——这正是价格表要解决的问题本身。
//
// 核对两件事：
//   1. 逐分量单价：账单自带 price 字段 × 账单实测倍率 × 汇率 → USD/百万，
//      应等于快照基础价 × 当时的档位倍率（能指出「是哪一档不对」）。
//   2. 端到端 quota：按快照算出的成本 → quota，与账单 quota 比（容差默认 0.5%，
//      下限 1 quota，因为 quota 是取整值）。这一条同时验证档位窗口是否判对。
//
// 用法：
//   bun run pricing:verify                # 人类可读报告，不一致时退出码 1
//   bun run pricing:verify --json         # 机器可读
//   bun run pricing:verify --tolerance 1  # 容差百分比
//   bun run pricing:verify --strict       # 快照里没有的模型也视为失败
//
// 安全：只发 GET /api/log/token，不写文件、不改配置、不打印密钥。
import { existsSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AdapterPricing } from '../src/services/api/protocol/types'
import { resolvePricingMultiplier, resolvePricingRates, type ResolvedPricingRates } from '../src/services/api/protocol/pricing-tiers'
import {
  loadSnapshot,
  snapshotAdapterPricing,
  type PricingSnapshot,
  type SnapshotModel,
} from '../src/services/api/protocol/pricing-snapshot'
import { decodeBillRecord, type DecodedBill } from './gateway-billing.js'
import { fetchBills, readProviderTarget } from './gateway-api.js'

/** one-api 系默认 500_000 quota = 1 USD；快照里带自己的值，优先用快照的 */
export const DEFAULT_QUOTA_PER_USD = 500_000
/** quota 是取整值，1 quota = $0.000002；容差下限就取它 */
const MIN_TOLERANCE = 1

export type VerifyStatus = 'ok' | 'mismatch' | 'unpriced' | 'undecodable' | 'no-time'

export type ComponentDrift = {
  /** 未命中输入 / 命中输入 / 输出 */
  component: 'miss' | 'hit' | 'out'
  /** 快照算出的 USD/百万（含档位倍率） */
  expected: number
  /** 账单自带 price × 账单实测倍率 × 汇率 */
  implied: number
}

export type VerifyRow = {
  id: string
  model: string
  at: string | undefined
  tier: string | undefined
  actualQuota: number
  predictedQuota: number
  /** (预测 − 实际) / 实际；实际为 0 时记 NaN 的替代值 0 */
  deviationPct: number
  status: VerifyStatus
  drift: ComponentDrift[]
  note?: string
}

export type VerifySummary = {
  total: number
  ok: number
  mismatch: number
  unpriced: number
  undecodable: number
  noTime: number
  tolerancePct: number
  quotaPerUsd: number
  worst?: VerifyRow
}

export type VerifyResult = { rows: VerifyRow[]; summary: VerifySummary }

type RawRecord = Record<string, unknown>

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

/** 账单记录时间：`created_at` 一般是 unix 秒；也接受 ISO 字符串 */
export function recordTime(record: RawRecord): Date | undefined {
  const raw = record.created_at
  if (typeof raw === 'number' && Number.isFinite(raw) && raw > 0) {
    // 秒 vs 毫秒：小于 1e12 视为秒
    return new Date(raw < 1e12 ? raw * 1000 : raw)
  }
  if (typeof raw === 'string' && raw.trim()) {
    const parsed = new Date(raw)
    return Number.isNaN(parsed.getTime()) ? undefined : parsed
  }
  return undefined
}

function toAdapterPricing(entry: SnapshotModel): AdapterPricing {
  return {
    currency: entry.currency ?? 'USD',
    ...entry.base,
    ...(entry.timezone ? { timezone: entry.timezone } : {}),
    ...(entry.tiers ? { tiers: entry.tiers } : {}),
    ...(entry.lengthTiers ? { lengthTiers: entry.lengthTiers } : {}),
  }
}

/** 快照里的模型名可能带 `[1m]` 之类的窗口后缀 */
function lookupModel(snapshot: PricingSnapshot, model: string): SnapshotModel | undefined {
  return snapshot.models[model] ?? snapshot.models[model.replace(/\[[^\]]*\]\s*$/, '')]
}

function usdPerMillionFromBillPrice(price: number, billMultiplier: number, quotaPerUsd: number) {
  // 账单 price 是「原始系数」，× 实测倍率 = quota/token，再换成 USD/百万
  return (price * billMultiplier * 1_000_000) / quotaPerUsd
}

function driftFor(
  bill: DecodedBill,
  rates: ResolvedPricingRates,
  multiplier: number,
  quotaPerUsd: number,
): ComponentDrift[] {
  const expected = {
    miss: rates.inputMissPerMillion * multiplier,
    hit: rates.inputHitPerMillion * multiplier,
    out: rates.outputPerMillion * multiplier,
  }
  return [
    {
      component: 'miss',
      expected: expected.miss,
      implied: usdPerMillionFromBillPrice(bill.prices.input, bill.multiplier, quotaPerUsd),
    },
    {
      component: 'hit',
      expected: expected.hit,
      implied: usdPerMillionFromBillPrice(bill.prices.cache, bill.multiplier, quotaPerUsd),
    },
    {
      component: 'out',
      expected: expected.out,
      implied: usdPerMillionFromBillPrice(bill.prices.completion, bill.multiplier, quotaPerUsd),
    },
  ]
}

/**
 * 纯函数：账单记录 × 快照 → 逐条核对结果。网络与文件都在调用方。
 *
 * `now` 只在记录缺时间时用作兜底；正常路径用记录自己的时间判档位，否则峰谷会判错。
 */
export function verifyBills(
  records: readonly RawRecord[],
  snapshot: PricingSnapshot,
  options: { tolerancePct?: number; now?: Date } = {},
): VerifyResult {
  const tolerancePct = options.tolerancePct ?? 0.5
  const quotaPerUsd = snapshot.quotaPerUsd ?? DEFAULT_QUOTA_PER_USD
  const rows: VerifyRow[] = []

  for (const record of records) {
    const model =
      typeof record.model_name === 'string' ? record.model_name : '(未知模型)'
    const bill = decodeBillRecord(record)

    if (!bill) {
      rows.push({
        id: String(record.id ?? '?'),
        model,
        at: recordTime(record)?.toISOString(),
        tier: undefined,
        actualQuota: num(record.quota) ?? 0,
        predictedQuota: 0,
        deviationPct: 0,
        status: 'undecodable',
        drift: [],
        note: '账单缺 price/raw_cost 字段（老记录），无法核对',
      })
      continue
    }

    const entry = lookupModel(snapshot, model)
    if (!entry) {
      rows.push({
        id: String(bill.id ?? '?'),
        model,
        at: recordTime(record)?.toISOString(),
        tier: bill.tier,
        actualQuota: bill.quota,
        predictedQuota: 0,
        deviationPct: 0,
        status: 'unpriced',
        drift: [],
        note: '快照里没有该模型（跑 pricing:sync 或补 settings 价格）',
      })
      continue
    }

    const at = recordTime(record) ?? options.now
    if (!at) {
      rows.push({
        id: String(bill.id ?? '?'),
        model,
        at: undefined,
        tier: bill.tier,
        actualQuota: bill.quota,
        predictedQuota: 0,
        deviationPct: 0,
        status: 'no-time',
        drift: [],
        note: '记录没有时间，无法判峰谷',
      })
      continue
    }

    const pricing = toAdapterPricing(entry)
    const multiplier = resolvePricingMultiplier(pricing, at)
    // 长度档用账单自己的 prompt 总长判（与客户端 `promptTokensOf` 同口径：miss + hit）
    const rates = resolvePricingRates(pricing, bill.promptTokens)
    const usd =
      bill.missTokens * rates.inputMissPerMillion +
      bill.cacheTokens * rates.inputHitPerMillion +
      bill.completionTokens * rates.outputPerMillion
    const predictedQuota = (usd * multiplier * quotaPerUsd) / 1_000_000
    const deviation = predictedQuota - bill.quota
    const deviationPct = bill.quota > 0 ? (deviation / bill.quota) * 100 : 0
    const tolerance = Math.max(MIN_TOLERANCE, (Math.abs(bill.quota) * tolerancePct) / 100)
    const status: VerifyStatus = Math.abs(deviation) <= tolerance ? 'ok' : 'mismatch'

    rows.push({
      id: String(bill.id ?? '?'),
      model,
      at: at.toISOString(),
      tier: bill.tier,
      actualQuota: bill.quota,
      predictedQuota,
      deviationPct,
      status,
      drift: driftFor(bill, rates, multiplier, quotaPerUsd),
      ...(status === 'mismatch'
        ? { note: `超容差（±${tolerance.toFixed(1)} quota）` }
        : {}),
    })
  }

  const count = (status: VerifyStatus) => rows.filter(row => row.status === status).length
  const mismatches = rows.filter(row => row.status === 'mismatch')
  const worst =
    mismatches.length > 0
      ? mismatches.reduce((a, b) => (Math.abs(b.deviationPct) > Math.abs(a.deviationPct) ? b : a))
      : undefined

  return {
    rows,
    summary: {
      total: rows.length,
      ok: count('ok'),
      mismatch: count('mismatch'),
      unpriced: count('unpriced'),
      undecodable: count('undecodable'),
      noTime: count('no-time'),
      tolerancePct,
      quotaPerUsd,
      ...(worst ? { worst } : {}),
    },
  }
}

const usd = (value: number) => value.toFixed(6).replace(/0+$/, '').replace(/\.$/, '')

/** 人类可读报告：默认只列不一致的行，摘要一行 */
export function formatVerifyReport(
  result: VerifyResult,
  meta: { provider: string; fetchedAt?: string; bills: number },
): string {
  const lines: string[] = []
  const s = result.summary
  lines.push(
    `provider=${meta.provider}　快照 ${meta.fetchedAt ?? '(无时间戳)'}　账单 ${meta.bills} 条`,
  )
  lines.push(
    `容差 ±${s.tolerancePct}%（下限 1 quota；${s.quotaPerUsd} quota = $1）`,
  )
  lines.push(
    `结果：ok ${s.ok}　mismatch ${s.mismatch}　unpriced ${s.unpriced}　` +
      `undecodable ${s.undecodable}　no-time ${s.noTime}`,
  )

  const problems = result.rows.filter(row => row.status !== 'ok')
  if (problems.length > 0) {
    lines.push('')
    for (const row of problems) {
      const when = row.at ? new Date(row.at).toISOString().replace('T', ' ').slice(0, 19) : '(无时间)'
      const tier = row.tier ? ` tier=${row.tier}` : ''
      const head =
        row.status === 'mismatch'
          ? `✗ #${row.id} ${row.model} ${when}${tier}　预测 ${usd(row.predictedQuota)} / 实际 ${row.actualQuota} quota（${row.deviationPct > 0 ? '+' : ''}${row.deviationPct.toFixed(1)}%）`
          : `· #${row.id} ${row.model} ${when}${tier}　${row.status}：${row.note ?? ''}`
      lines.push(head)
      for (const d of row.drift) {
        lines.push(
          `    ${d.component.padEnd(4)} 快照 $${usd(d.expected)}/M　账单推算 $${usd(d.implied)}/M`,
        )
      }
    }
  }

  if (s.mismatch === 0 && s.unpriced === 0) {
    lines.push('')
    lines.push('全部一致：快照价格（系数 × 分组 × unit）与账单同口径，档位判断也对。')
  }
  if (s.unpriced > 0) {
    lines.push('')
    lines.push(`有 ${s.unpriced} 条账单的模型不在快照里：跑 bun run pricing:sync，或补 settings 价格。`)
  }
  return lines.join('\n')
}

type Args = {
  /** 未给时由 settings.activeProvider 决定（不写死名字，见 resolveProviderName） */
  provider: string | undefined
  settingsPath: string
  json: boolean
  strict: boolean
  tolerancePct: number
}

export function parseVerifyArgs(argv: string[]): Args {
  const value = (flag: string): string | undefined => {
    const index = argv.indexOf(flag)
    if (index < 0) return undefined
    const next = argv[index + 1]
    return next && !next.startsWith('--') ? next : undefined
  }
  const tolerance = Number(value('--tolerance') ?? '0.5')
  return {
    provider: value('--provider'),
    settingsPath: value('--settings') ?? join(homedir(), '.claude', 'settings.json'),
    json: argv.includes('--json'),
    strict: argv.includes('--strict'),
    tolerancePct: Number.isFinite(tolerance) && tolerance >= 0 ? tolerance : 0.5,
  }
}

/** 退出码：不一致 → 1；--strict 时「快照没覆盖」也算失败 */
export function exitCodeFor(result: VerifyResult, strict: boolean): number {
  if (result.summary.mismatch > 0) return 1
  if (strict && result.summary.unpriced > 0) return 1
  return 0
}

async function main(): Promise<void> {
  const args = parseVerifyArgs(process.argv.slice(2))
  if (!existsSync(args.settingsPath)) throw new Error(`找不到 ${args.settingsPath}`)

  // provider 名先解析：`--provider` > settings.activeProvider > 第一个 provider。
  // 写死默认名会在 provider 改名后失效（快照存在旧名下、verify 报「没有 provider」）。
  const target = await readProviderTarget(args.settingsPath, args.provider)
  const provider = target.providerName

  const snapshot = loadSnapshot(provider)
  if (!snapshot) {
    throw new Error(`没有快照（${provider}）。先跑一次：bun run pricing:sync --provider ${provider}`)
  }

  const records = await fetchBills(target)
  const result = verifyBills(records, snapshot, { tolerancePct: args.tolerancePct })

  if (args.json) {
    console.log(
      JSON.stringify(
        { provider, fetchedAt: snapshot.fetchedAt, bills: records.length, ...result },
        null,
        2,
      ),
    )
  } else {
    console.log(
      formatVerifyReport(result, {
        provider,
        ...(snapshot.fetchedAt ? { fetchedAt: snapshot.fetchedAt } : {}),
        bills: records.length,
      }),
    )
  }

  process.exit(exitCodeFor(result, args.strict))
}

if (import.meta.main) {
  await main()
}
