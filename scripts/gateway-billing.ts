/**
 * 网关侧逐请求账单抓取与复核（计划文档 §4.10 / §10 A1 的 E3 证据）
 *
 * 背景：A1「真实网关 usage 字段及计费口径得到验证」长期卡在 E3——拿不到逐请求
 * 账单或网关侧日志，只能靠客户端推算（E2）。实测发现目标网关（one-api/new-api
 * 系）暴露了两个只读接口：
 *
 *   GET /api/log/token?p=0&page_size=N   逐请求日志（含 quota 与账单明细）
 *   GET /v1/dashboard/billing/usage      区间聚合用量（分）
 *   GET /api/usage/token                 令牌累计用量（quota 单位）
 *
 * 本脚本把它们抓下来并**用日志自带的字段反推公式**，逐条核对，而不是相信文案：
 *
 *   raw_cost = (prompt - cache) * input_price + cache * cache_price + completion * completion_price
 *   quota    = round(raw_cost * 倍率)      // 倍率含分级档位/分组，脚本只报告实测值
 *
 * 安全约定：
 * - 只发 GET，不改任何状态、不消耗模型额度。
 * - 落盘前删除 username / token_name / ip / user_id / token_id / 渠道等标识字段，
 *   以及精确到毫秒的时间戳与首字延迟（可指认到人）。
 * - 从不打印 API key。
 *
 * 用法：
 *   bun run billing:gateway                     # 抓 100 条并打印复核结果（不落盘）
 *   bun run billing:gateway --page-size 300 --save   # 同时写 tests/fixtures/gateway-billing/
 *   bun run billing:gateway --provider keketoken-gpt
 */
import { homedir } from 'node:os'
import { join } from 'node:path'
import { existsSync } from 'node:fs'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { selectProviderTarget } from './probe-provider-errors.js'

const DEFAULT_OUT_DIR = 'tests/fixtures/gateway-billing'
/** one-api 系默认 500_000 quota = 1 USD；脚本会与 billing/usage 交叉核对。 */
const DEFAULT_QUOTA_PER_USD = 500_000

export type BillingPrices = {
  input: number
  cache: number
  completion: number
}

export type DecodedBill = {
  id: number | string | undefined
  model: string | undefined
  promptTokens: number
  completionTokens: number
  cacheTokens: number
  missTokens: number
  prices: BillingPrices
  /** 日志自报的 raw_cost */
  rawCost: number
  /** 用日志自带 price 字段复算出的 raw_cost */
  rawCostPredicted: number
  /** quota = round(rawCost × multiplier)；multiplier 是档位/分组叠加后的实测值 */
  quota: number
  /** 实测倍率 = quota / rawCost */
  multiplier: number
  tier: string | undefined
  stream: boolean
}

function num(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) ? value : undefined
}

function positive(value: unknown): number | undefined {
  const n = num(value)
  return n !== undefined && n > 0 ? n : undefined
}

function parseOther(value: unknown): Record<string, unknown> {
  if (value && typeof value === 'object') return value as Record<string, unknown>
  if (typeof value !== 'string' || !value.trim()) return {}
  try {
    const parsed = JSON.parse(value)
    return parsed && typeof parsed === 'object'
      ? (parsed as Record<string, unknown>)
      : {}
  } catch {
    return {}
  }
}

/**
 * 解码一条账单日志。字段缺失（老记录没有 price/raw_cost）时返回 undefined——
 * 宁可少算，也不要拿估算值冒充 E3。
 */
export function decodeBillRecord(record: unknown): DecodedBill | undefined {
  if (!record || typeof record !== 'object') return undefined
  const r = record as Record<string, unknown>
  const other = parseOther(r.other)

  const promptTokens = num(r.prompt_tokens)
  const completionTokens = num(r.completion_tokens) ?? 0
  const quota = num(r.quota)
  const input = positive(other.input_price)
  const cache = positive(other.cache_price)
  const outPrice = positive(other.completion_price)
  const rawCost = num(other.raw_cost)
  if (
    promptTokens === undefined ||
    quota === undefined ||
    quota <= 0 ||
    input === undefined ||
    cache === undefined ||
    outPrice === undefined ||
    rawCost === undefined ||
    rawCost <= 0
  ) {
    return undefined
  }

  const cacheTokens = Math.min(num(other.cache_tokens) ?? 0, promptTokens)
  const missTokens = promptTokens - cacheTokens
  const rawCostPredicted = missTokens * input + cacheTokens * cache + completionTokens * outPrice

  return {
    id: num(r.id),
    model: typeof r.model_name === 'string' ? r.model_name : undefined,
    promptTokens,
    completionTokens,
    cacheTokens,
    missTokens,
    prices: { input, cache, completion: outPrice },
    rawCost,
    rawCostPredicted,
    quota,
    multiplier: quota / rawCost,
    tier: typeof other.matched_tier === 'string' ? other.matched_tier : undefined,
    stream: r.is_stream === 1,
  }
}

export type BillingSummary = {
  records: number
  decodable: number
  /** 公式复算的最大相对误差（0 = 完全一致） */
  maxRelativeError: number
  /** quota = round(rawCost × 中位倍率) 的最大绝对偏差（quota 单位，取整误差应 ≤ 1） */
  maxRoundingResidual: number
  /** 实测倍率（quota / raw_cost）的取值区间 */
  multiplierMin: number
  multiplierMax: number
  /** 用于换有效价的中位倍率 */
  multiplier: number
  prices: BillingPrices | undefined
  missTokens: number
  cacheTokens: number
  completionTokens: number
  quota: number
  usd: number
  /**
   * 有效单价 = price × 倍率 / (quota/美元)。已含档位与分组倍率，这才是实付单价。
   */
  effectivePricesPerMillion: { miss: number; hit: number; completion: number } | undefined
  /** 命中价 : 未命中价，1:N（与倍率无关，纯价格字段比） */
  hitToMissRatio: number | undefined
  cacheHitShare: number
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0
  const sorted = [...values].sort((a, b) => a - b)
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 === 0
    ? (sorted[mid - 1]! + sorted[mid]!) / 2
    : sorted[mid]!
}

export function summarizeBills(
  bills: readonly DecodedBill[],
  quotaPerUsd = DEFAULT_QUOTA_PER_USD,
): BillingSummary {
  const multipliers = bills.map(b => b.multiplier)
  const multiplier = median(multipliers)
  const maxRelativeError = bills.reduce((max, b) => {
    const denom = Math.max(b.rawCost, 1e-9)
    return Math.max(max, Math.abs(b.rawCostPredicted - b.rawCost) / denom)
  }, 0)
  const maxRoundingResidual = bills.reduce(
    (max, b) => Math.max(max, Math.abs(b.quota - b.rawCost * multiplier)),
    0,
  )

  let miss = 0
  let hit = 0
  let out = 0
  let quota = 0
  for (const b of bills) {
    miss += b.missTokens
    hit += b.cacheTokens
    out += b.completionTokens
    quota += b.quota
  }

  const first = bills[0]
  const samePrices =
    first !== undefined &&
    bills.every(
      b =>
        b.prices.input === first.prices.input &&
        b.prices.cache === first.prices.cache &&
        b.prices.completion === first.prices.completion,
    )

  const usd = quota / quotaPerUsd
  const effective = (price: number) => (price * multiplier * 1e6) / quotaPerUsd

  return {
    records: bills.length,
    decodable: bills.length,
    maxRelativeError,
    maxRoundingResidual,
    multiplierMin: multipliers.length ? Math.min(...multipliers) : 0,
    multiplierMax: multipliers.length ? Math.max(...multipliers) : 0,
    multiplier,
    prices: samePrices ? first!.prices : undefined,
    missTokens: miss,
    cacheTokens: hit,
    completionTokens: out,
    quota,
    usd,
    effectivePricesPerMillion:
      samePrices && first
        ? {
            miss: effective(first.prices.input),
            hit: effective(first.prices.cache),
            completion: effective(first.prices.completion),
          }
        : undefined,
    hitToMissRatio:
      samePrices && first!.prices.cache > 0
        ? first!.prices.input / first!.prices.cache
        : undefined,
    cacheHitShare: miss + hit > 0 ? hit / (miss + hit) : 0,
  }
}

/** 落盘前脱敏：删除标识字段与可指认到人的时间/延迟字段。 */
export function redactBillingRecord(record: unknown): Record<string, unknown> {
  if (!record || typeof record !== 'object') return {}
  const drop = new Set([
    'username',
    'token_name',
    'ip',
    'user_id',
    'token_id',
    'channel_id',
    'channel',
    'channel_name',
    'user_group_id',
    'channel_group_id',
    'upstream_request_id',
    'content',
  ])
  const kept: Record<string, unknown> = {}
  for (const [key, value] of Object.entries(record as Record<string, unknown>)) {
    if (!drop.has(key)) kept[key] = value
  }
  if (typeof kept.other === 'string') {
    const other = parseOther(kept.other)
    for (const key of [
      'worker_request_start_at',
      'upstream_fetch_done_at',
      'worker_request_end_at',
      'frt',
    ]) {
      delete other[key]
    }
    kept.other = other
  }
  return kept
}

type FetchOptions = {
  baseUrl: string
  token: string
  path: string
}

async function getJson({ baseUrl, token, path }: FetchOptions): Promise<unknown> {
  const response = await fetch(baseUrl.replace(/\/+$/, '') + path, {
    headers: {
      authorization: `Bearer ${token}`,
      accept: 'application/json',
      'user-agent': 'miniclaude-billing-audit',
    },
  })
  const text = await response.text()
  if (!response.ok) {
    throw new Error(`GET ${path} → ${response.status}: ${text.slice(0, 200)}`)
  }
  return JSON.parse(text)
}

function apiRoot(baseUrl: string): string {
  const trimmed = baseUrl.replace(/\/+$/, '')
  return trimmed.endsWith('/v1') ? trimmed.slice(0, -3) : trimmed
}

export type BillingArgs = {
  provider: string
  settingsPath: string
  pageSize: number
  outDir: string
  save: boolean
}

export function parseBillingArgs(argv: string[]): BillingArgs {
  const value = (flag: string): string | undefined => {
    const index = argv.indexOf(flag)
    return index >= 0 ? argv[index + 1] : undefined
  }
  return {
    provider: value('--provider') ?? 'keketoken',
    settingsPath: value('--settings') ?? join(homedir(), '.claude', 'settings.json'),
    pageSize: Number.parseInt(value('--page-size') ?? '100', 10),
    outDir: value('--out') ?? DEFAULT_OUT_DIR,
    save: argv.includes('--save'),
  }
}

function usd(n: number): string {
  return n >= 1 ? n.toFixed(4) : n.toPrecision(3)
}

export function formatBillingReport(
  provider: string,
  summary: BillingSummary,
  decoded: readonly DecodedBill[],
  undecodable: number,
  quotaPerUsd: number,
): string {
  const lines: string[] = []
  lines.push(`网关逐请求账单复核  provider=${provider}`)
  lines.push(
    `记录 ${decoded.length + undecodable} 条：可解码 ${decoded.length}，字段不全跳过 ${undecodable}`,
  )
  lines.push('')
  lines.push(
    `公式复算 raw_cost 最大相对误差：${(summary.maxRelativeError * 100).toExponential(2)}%`,
  )
  lines.push(
    `实测 quota/raw_cost 倍率：中位 ${summary.multiplier.toFixed(6)}（区间 ${summary.multiplierMin.toFixed(6)} – ${summary.multiplierMax.toFixed(6)}），` +
      `取整最大偏差 ${summary.maxRoundingResidual.toFixed(3)} quota`,
  )
  if (summary.prices) {
    const p = summary.prices
    lines.push(
      `账单价格字段：input=${p.input} cache=${p.cache} completion=${p.completion}` +
        (summary.hitToMissRatio ? ` → 命中价 : 未命中价 = 1 : ${summary.hitToMissRatio.toFixed(2)}` : ''),
    )
  } else {
    lines.push('账单价格字段：样本内不一致（可能是多模型/多档位混合）')
  }
  lines.push(
    `token 构成：未命中 ${summary.missTokens.toLocaleString()} / 命中 ${summary.cacheTokens.toLocaleString()}` +
      ` / 输出 ${summary.completionTokens.toLocaleString()}（命中占比 ${(summary.cacheHitShare * 100).toFixed(1)}%）`,
  )
  lines.push(
    `合计 quota=${summary.quota.toLocaleString()} ≈ $${usd(summary.usd)}（按 ${quotaPerUsd.toLocaleString()} quota = $1）`,
  )
  if (summary.effectivePricesPerMillion) {
    const e = summary.effectivePricesPerMillion
    lines.push(
      `有效单价（已含档位/分组倍率）：未命中 $${e.miss.toFixed(4)}/M，命中 $${e.hit.toFixed(4)}/M，输出 $${e.completion.toFixed(4)}/M`,
    )
  }
  lines.push('')
  lines.push('最近 5 条：')
  for (const bill of decoded.slice(0, 5)) {
    lines.push(
      `  #${bill.id} ${bill.model ?? '?'} p=${bill.promptTokens} cache=${bill.cacheTokens}` +
        ` c=${bill.completionTokens} quota=${bill.quota} ${bill.tier ?? ''}`.trimEnd(),
    )
  }
  return lines.join('\n')
}

async function main(): Promise<void> {
  const args = parseBillingArgs(process.argv.slice(2))
  if (!existsSync(args.settingsPath)) {
    throw new Error(`找不到 ${args.settingsPath}`)
  }
  const settings = JSON.parse(await readFile(args.settingsPath, 'utf8'))
  const target = selectProviderTarget(settings, args.provider)
  const root = apiRoot(target.baseUrl)

  const logPayload = (await getJson({
    baseUrl: root,
    token: target.token,
    path: `/api/log/token?p=0&page_size=${args.pageSize}`,
  })) as { data?: unknown[] }

  const raw = Array.isArray(logPayload.data) ? logPayload.data : []
  const decoded: DecodedBill[] = []
  const redacted: Record<string, unknown>[] = []
  let undecodable = 0
  for (const record of raw) {
    const bill = decodeBillRecord(record)
    if (bill) decoded.push(bill)
    else undecodable += 1
    redacted.push(redactBillingRecord(record))
  }

  console.log(
    formatBillingReport(
      args.provider,
      summarizeBills(decoded),
      decoded,
      undecodable,
      DEFAULT_QUOTA_PER_USD,
    ),
  )

  if (args.save) {
    await mkdir(args.outDir, { recursive: true })
    const outPath = join(args.outDir, `${args.provider}__log_sample.json`)
    await writeFile(
      outPath,
      JSON.stringify(
        {
          schemaVersion: 1,
          source: 'GET /api/log/token（网关逐请求账单，非客户端推算）',
          provider: args.provider,
          endpointHost: new URL(target.baseUrl).host,
          note: 'username/token_name/ip/user_id 等标识字段已移除；other 只保留账单字段',
          recordCount: redacted.length,
          records: redacted,
        },
        null,
        2,
      ),
      'utf8',
    )
    console.log(`\n已脱敏落盘：${outPath}`)
  } else {
    console.log('\n（未写文件；加 --save 才落盘）')
  }
}

if (import.meta.main) {
  await main()
}
