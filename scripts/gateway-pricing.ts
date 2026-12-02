/**
 * 生成网关价格快照（`bun run pricing:sync`）
 *
 * 设计见 docs/2026-11-23-gateway-pricing-design.md。三个只读接口：
 *   GET /api/pricing        分档表达式（含峰/谷两分支系数）或经典倍率、enable_groups
 *   GET /api/ratio_config   分组倍率 group_ratio、经典倍率的 model_ratio/completion_ratio/cache_ratio
 *   GET /api/log/token      逐请求账单（标定 unit、拿 use_group）
 *
 * 计价：USD/百万 = 系数 × group_ratio × unit(billing_mode) × 2      （2 = 1e6 / 500000）
 *
 * `unit` 是转售方的折扣计价层（官方 API 没有，接口也不给），只能从账单学：
 *   unit = (quota / raw_cost) ÷ group_ratio
 * 实测 tiered_expr = 0.5、经典倍率 = 1.0。学到的值写进快照的 calibration，
 * 以后偏了由 `pricing:verify` 发现，而不是静默改价。
 *
 * 用法：
 *   bun run pricing:sync                 # 抓取并写入 ~/.claude/pricing-cache/<provider>.json
 *   bun run pricing:sync --print         # 只打印快照，不写文件
 *   bun run pricing:sync --provider keketoken-gpt
 *   bun run pricing:sync --no-verify     # 跳过回放自检（不推荐：可能写入算不出账单的价格）
 *
 * 写文件**前**会拿同一次拉到的账单回放刚生成的快照（`pricing:verify` 的纯函数部分）：
 * 学到的 `unit` 与解析出的系数必须能重算出这些账单的 `quota`。不一致就退出码 1 且不落盘——
 * 落一个算不出账的价格，比不落更糟。
 *
 * 安全：只发 GET，不发模型请求；不写密钥；不改 settings.json。
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import type { PricingLengthTier, PricingTier } from '../src/services/api/protocol/types'
import type {
  PricingSnapshot,
  SnapshotModel,
  SnapshotPrice,
} from '../src/services/api/protocol/pricing-snapshot'
import { snapshotPath } from '../src/services/api/protocol/pricing-snapshot'
import {
  parseBillingExpr,
  ratioToCoefs,
  type BillingCoefs,
} from '../src/services/api/protocol/billing-expr'
import { normalizeModelName, selectProviderTarget } from './probe-provider-errors.js'
import { apiRoot, fetchBills, getJson, resolveProviderName } from './gateway-api.js'
import { formatVerifyReport, verifyBills } from './gateway-pricing-verify.js'

const QUOTA_PER_USD = 500_000

type PricingEntry = {
  model_name?: unknown
  billing_mode?: unknown
  billing_expr?: unknown
  enable_groups?: unknown
  model_ratio?: unknown
  completion_ratio?: unknown
  cache_ratio?: unknown
  create_cache_ratio?: unknown
}

type RatioConfig = {
  model_ratio?: Record<string, number>
  completion_ratio?: Record<string, number>
  cache_ratio?: Record<string, number>
  model_price?: Record<string, number>
  group_ratio?: Record<string, number>
}

type Args = {
  /** 未给时由 settings.activeProvider 决定（不写死名字，见 resolveProviderName） */
  provider: string | undefined
  settingsPath: string
  print: boolean
  /** 写文件前用账单回放自检（默认开） */
  verify: boolean
  out: string | undefined
}

export function parseArgs(argv: string[]): Args {
  const value = (flag: string): string | undefined => {
    const index = argv.indexOf(flag)
    return index >= 0 ? argv[index + 1] : undefined
  }
  return {
    provider: value('--provider'),
    settingsPath: value('--settings') ?? join(homedir(), '.claude', 'settings.json'),
    print: argv.includes('--print'),
    verify: !argv.includes('--no-verify'),
    out: value('--out'),
  }
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function parseOther(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object') return value as Record<string, unknown>
  if (typeof value !== 'string' || !value.trim()) return {}
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, unknown>) : {}
  } catch {
    return {}
  }
}

function median(values: readonly number[]): number {
  const sorted = [...values].sort((a, b) => a - b)
  return sorted[Math.floor(sorted.length / 2)]!
}

/** provider 配置里用到的模型名（去掉 `[1m]` 之类的窗口后缀） */
export function modelsInUse(provider: Record<string, unknown> | undefined): string[] {
  const out = new Set<string>()
  const push = (value: unknown) => {
    if (typeof value !== 'string' || !value.trim()) return
    out.add(normalizeModelName(value.trim()))
  }
  push(provider?.model)
  const defaults = provider?.defaultModels
  if (defaults && typeof defaults === 'object') {
    for (const value of Object.values(defaults as Record<string, unknown>)) push(value)
  }
  const env = provider?.env
  if (env && typeof env === 'object') {
    for (const [key, value] of Object.entries(env as Record<string, unknown>)) {
      if (/MODEL/.test(key)) push(value)
    }
  }
  return [...out]
}

/** 从账单里取本令牌实际使用的分组名（如 "deepseek"）与命中率最高的分组倍率 */
export function readGroup(
  records: readonly unknown[],
): { name?: string; ratio?: number } {
  const names = new Map<string, number>()
  const ratios: number[] = []
  for (const record of records) {
    if (!record || typeof record !== 'object') continue
    const r = record as Record<string, unknown>
    const name = typeof r.use_group === 'string' ? r.use_group : undefined
    if (name) names.set(name, (names.get(name) ?? 0) + 1)
    const other = parseOther(r.other)
    const ratio = num(other.group_ratio)
    if (ratio !== undefined && ratio > 0) ratios.push(ratio)
  }
  const top = [...names.entries()].sort((a, b) => b[1] - a[1])[0]?.[0]
  return {
    ...(top ? { name: top } : {}),
    ...(ratios.length > 0 ? { ratio: median(ratios) } : {}),
  }
}

/**
 * 学 `unit`：按 billing_mode 分组。
 * - tiered_expr：账单里带 `raw_cost`，`unit = (quota/raw_cost) ÷ group_ratio`
 * - 经典倍率：`raw = p×ratio + c×ratio×completion + cr×ratio×cache`，同上取比
 */
export function learnUnits(
  records: readonly unknown[],
  ratioConfig: RatioConfig,
  groupRatio: number | undefined,
): Record<string, { unit: number; samples: number }> {
  if (!groupRatio || groupRatio <= 0) return {}
  const exprUnits: number[] = []
  const ratioUnits: number[] = []
  for (const record of records) {
    if (!record || typeof record !== 'object') continue
    const r = record as Record<string, unknown>
    const quota = num(r.quota)
    if (quota === undefined || quota <= 0) continue
    const other = parseOther(r.other)
    const rawCost = num(other.raw_cost)
    if (rawCost !== undefined && rawCost > 0) {
      exprUnits.push(quota / rawCost / groupRatio)
      continue
    }
    const model = typeof r.model_name === 'string' ? r.model_name : undefined
    if (!model) continue
    const modelRatio = ratioConfig.model_ratio?.[model]
    if (modelRatio === undefined) continue
    const completionRatio = ratioConfig.completion_ratio?.[model] ?? 1
    const cacheRatio = ratioConfig.cache_ratio?.[model]
    const prompt = num(r.prompt_tokens) ?? 0
    const completion = num(r.completion_tokens) ?? 0
    const cacheTokens = num(other.cache_tokens) ?? 0
    const raw =
      (prompt - cacheTokens) * modelRatio +
      cacheTokens * modelRatio * (cacheRatio ?? modelRatio) +
      completion * modelRatio * completionRatio
    if (raw > 0) ratioUnits.push(quota / raw / groupRatio)
  }
  const out: Record<string, { unit: number; samples: number }> = {}
  if (exprUnits.length > 0) out.tiered_expr = { unit: median(exprUnits), samples: exprUnits.length }
  if (ratioUnits.length > 0) out.ratio = { unit: median(ratioUnits), samples: ratioUnits.length }
  return out
}

/** 系数 → 每百万美元价 */
function priceFromCoefs(coefs: BillingCoefs, scale: number): SnapshotPrice {
  const ui = (x: number) => Number((x * scale).toFixed(6))
  return {
    inputMissPerMillion: ui(coefs.p),
    ...(coefs.cr > 0 ? { inputHitPerMillion: ui(coefs.cr) } : {}),
    outputPerMillion: ui(coefs.c),
    ...(coefs.cc > 0 ? { cacheWritePerMillion: ui(coefs.cc) } : {}),
  }
}

export type BuiltModel =
  | { ok: true; model: string; entry: SnapshotModel; note: string }
  | { ok: false; model: string; reason: string }

/**
 * 各 `billing_mode` 的 `unit` 实测默认值。
 *
 * `unit` 是转售方的折扣计价层（官方 API 没有，接口也不给），正常从账单学。但账单窗口里
 * 没有该模式的样本时**不能借用另一种模式的 unit**：两种模式的 unit 不同（实测 ratio 1.0、
 * tiered_expr 0.5），跨模式借会稳定地差 2 倍——那正是「成本显示比账单多一倍」的故障。
 *
 * `ratio = 1.0` 有独立证据：`glm-5.3-flash` 一条真实记录的 quota 恰好等于
 * `prompt×0.4×0.25 + completion×0.4×3.5×0.25`，即 quota/raw = group_ratio，无额外系数。
 */
const MODE_DEFAULT_UNIT: Record<string, { unit: number; samples: number }> = {
  ratio: { unit: 1, samples: 0 },
}

export function buildModel(params: {
  model: string
  pricing: PricingEntry | undefined
  ratioConfig: RatioConfig
  groupRatio: number | undefined
  units: Record<string, { unit: number; samples: number }>
}): BuiltModel {
  const { model, pricing, ratioConfig, groupRatio, units } = params
  if (!groupRatio || groupRatio <= 0) {
    return { ok: false, model, reason: '账单里没有分组倍率（group_ratio）' }
  }

  const expr = typeof pricing?.billing_expr === 'string' ? pricing.billing_expr : undefined
  if (expr) {
    const parsed = parseBillingExpr(expr)
    if ('reason' in parsed) return { ok: false, model, reason: parsed.reason }
    const billingMode = typeof pricing?.billing_mode === 'string' ? pricing.billing_mode : 'tiered_expr'
    const unit = units[billingMode] ?? MODE_DEFAULT_UNIT[billingMode]
    if (!unit) {
      return { ok: false, model, reason: `没有 ${billingMode} 路径的账单样本，学不到 unit` }
    }
    const scale = groupRatio * unit.unit * (1_000_000 / QUOTA_PER_USD)
    const tiers: PricingTier[] | undefined =
      parsed.dimension === 'hour' && parsed.multiplier !== undefined
        ? parsed.windows.map(window => ({
            from: window.from,
            to: window.to,
            multiplier: parsed.multiplier!,
          }))
        : undefined
    // 长度档（`len <= N` 的另一分支）：与时间档位可以同时存在，各存各的。
    const lengthTiers: PricingLengthTier[] | undefined =
      parsed.dimension === 'len' && parsed.above && parsed.aboveTokens !== undefined
        ? [{ aboveTokens: parsed.aboveTokens, ...priceFromCoefs(parsed.above, scale) }]
        : undefined
    const shape = tiers
      ? `分时 ${tiers.map(t => `${t.from}-${t.to}×${t.multiplier}`).join(' / ')}`
      : lengthTiers
        ? lengthTiers
            .map(t => `长度档 >${t.aboveTokens}: miss $${t.inputMissPerMillion}/M`)
            .join(' / ')
        : '单一价'
    return {
      ok: true,
      model,
      entry: {
        source: 'expr',
        currency: 'USD',
        ...(parsed.timezone ? { timezone: parsed.timezone } : {}),
        base: priceFromCoefs(parsed.base, scale),
        ...(tiers ? { tiers } : {}),
        ...(lengthTiers ? { lengthTiers } : {}),
        calibration: {
          billingMode,
          unit: unit.unit,
          samples: unit.samples,
          derived: false,
        },
      },
      note:
        shape + `；unit=${unit.unit.toFixed(4)}（${unit.samples} 条样本）`,
    }
  }

  const modelRatio = num(pricing?.model_ratio) ?? ratioConfig.model_ratio?.[model]
  const completionRatio =
    num(pricing?.completion_ratio) ?? ratioConfig.completion_ratio?.[model]
  if (modelRatio === undefined || completionRatio === undefined) {
    return { ok: false, model, reason: '两个接口里都没有该模型的计价字段' }
  }
  const derived = units.ratio === undefined
  const unit = units.ratio ?? MODE_DEFAULT_UNIT.ratio!
  const cacheRatio = num(pricing?.cache_ratio) ?? ratioConfig.cache_ratio?.[model]
  const createCacheRatio = num(pricing?.create_cache_ratio)
  const coefs = ratioToCoefs({
    modelRatio,
    completionRatio,
    ...(cacheRatio !== undefined ? { cacheRatio } : {}),
    ...(createCacheRatio !== undefined ? { createCacheRatio } : {}),
  })
  const scale = groupRatio * unit.unit * (1_000_000 / QUOTA_PER_USD)
  return {
    ok: true,
    model,
    entry: {
      source: 'ratio',
      currency: 'USD',
      base: priceFromCoefs(coefs, scale),
      calibration: { billingMode: 'ratio', unit: unit.unit, samples: unit.samples, derived },
    },
    note: `经典倍率 ${modelRatio}×${completionRatio}；unit=${unit.unit.toFixed(4)}` +
      (derived ? '（无该模式的账单样本，用实测默认 unit=1）' : `（${unit.samples} 条样本）`),
  }
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2))
  if (!existsSync(args.settingsPath)) throw new Error(`找不到 ${args.settingsPath}`)
  const settings = JSON.parse(await readFile(args.settingsPath, 'utf8'))
  const providerName = resolveProviderName(settings, args.provider)
  const provider = (settings.providers ?? {})[providerName] as Record<string, unknown> | undefined
  const target = selectProviderTarget(settings, providerName)
  const root = apiRoot(target.baseUrl)

  const pricingPayload = (await getJson(`${root}/api/pricing`, target.token)) as {
    data?: PricingEntry[]
  }
  const pricingByModel = new Map<string, PricingEntry>()
  for (const entry of pricingPayload.data ?? []) {
    if (typeof entry.model_name === 'string') pricingByModel.set(entry.model_name, entry)
  }

  const ratioConfig = ((await getJson(`${root}/api/ratio_config`, target.token)) as {
    data?: RatioConfig
  }).data ?? {}

  const records = await fetchBills({ providerName, root, token: target.token, host: new URL(root).host })
  const group = readGroup(records)
  const units = learnUnits(records, ratioConfig, group.ratio)

  const models = modelsInUse(provider)
  const built: SnapshotModel[] = []
  console.log(`provider=${providerName}  host=${new URL(target.baseUrl).host}`)
  console.log(
    `分组：${group.name ?? '(未知)'} ratio=${group.ratio ?? '(未知)'}　账单样本 ${records.length} 条`,
  )
  for (const [mode, learned] of Object.entries(units)) {
    console.log(`  unit[${mode}] = ${learned.unit.toFixed(6)}（${learned.samples} 条样本）`)
  }
  console.log('')

  const snapshot: PricingSnapshot = {
    schemaVersion: 1,
    provider: providerName,
    host: new URL(target.baseUrl).host,
    fetchedAt: new Date().toISOString(),
    quotaPerUsd: QUOTA_PER_USD,
    ...(group.name || group.ratio ? { group } : {}),
    models: {},
  }

  for (const model of models) {
    const result = buildModel({
      model,
      pricing: pricingByModel.get(model),
      ratioConfig,
      groupRatio: group.ratio,
      units,
    })
    if ('reason' in result) {
      console.log(`[${model}] 跳过：${result.reason}`)
      continue
    }
    snapshot.models[model] = result.entry
    built.push(result.entry)
    const base = result.entry.base
    console.log(
      `[${model}] miss $${base.inputMissPerMillion}/M  hit $${base.inputHitPerMillion ?? '-'}/M` +
        `  out $${base.outputPerMillion}/M  ${result.note}`,
    )
  }

  if (built.length === 0) {
    console.log('\n没有任何模型可写入快照（见上方跳过原因）。')
    return
  }

  // 标定即回放：用同一次拉到的账单验算刚生成的快照。多花 0 次网络请求，
  // 却能拦住「解析器算错系数」「unit 学错模式」这类静默错误。
  if (args.verify) {
    console.log('')
    const result = verifyBills(records, snapshot)
    console.log(
      formatVerifyReport(result, {
        provider: providerName,
        ...(snapshot.fetchedAt ? { fetchedAt: snapshot.fetchedAt } : {}),
        bills: records.length,
      }),
    )
    if (result.summary.mismatch > 0) {
      console.error(
        '\n回放不一致：刚生成的快照算不出这些账单，**未写入**。先修价格链；确实要强写用 --no-verify。',
      )
      process.exit(1)
    }
  }

  if (args.print) {
    console.log('\n--- 快照 ---')
    console.log(JSON.stringify(snapshot, null, 2))
    return
  }

  const path = args.out ?? snapshotPath(providerName)
  await mkdir(join(path, '..'), { recursive: true })
  await writeFile(path, JSON.stringify(snapshot, null, 2) + '\n', 'utf8')
  console.log(`\n已写入 ${path}`)
  console.log('（应用启动时会读它；settings.json 里的 pricing 继续作为兜底）')
}

if (import.meta.main) {
  await main()
}
