// MiniClaude/src/services/api/protocol/pricing-snapshot.ts
//
// 运行时读「网关价格快照」（由 `bun run pricing:sync` 生成），把接口给的规则变成
// `AdapterPricing`。设计见 docs/2026-11-23-gateway-pricing-design.md。
//
// 为什么是快照而不是逐请求调接口：`getModelCosts()` 是同步热路径，逐请求网络调用会
// 加延迟并把成本计算变成可失败的路径。快照带 `fetchedAt`，过期由 sync 命令负责刷新。
//
// 降级顺序（快照 → settings 静态价 → 0 成本）由 `getModelCosts` 负责；本模块只回答
// 「快照里有没有这个模型的价」。
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import type { AdapterPricing, PricingTier } from './types.js'
import { isValidTimezone, parseHhMm } from './pricing-tiers.js'

export type SnapshotPrice = {
  inputMissPerMillion: number
  inputHitPerMillion?: number
  outputPerMillion: number
  cacheWritePerMillion?: number
}

export type SnapshotModel = {
  /** 取价形态：分档表达式 / 经典倍率 / 按次固定价 */
  source: 'expr' | 'ratio' | 'model_price'
  currency?: string
  /** 分时档位的时区（IANA） */
  timezone?: string
  base: SnapshotPrice
  tiers?: PricingTier[]
  /** 标定来源，便于排查「价格从哪来」 */
  calibration?: {
    billingMode?: string
    unit?: number
    samples?: number
    derived?: boolean
  }
}

export type PricingSnapshot = {
  schemaVersion: 1
  provider?: string
  host?: string
  fetchedAt?: string
  quotaPerUsd?: number
  group?: { name?: string; ratio?: number }
  models: Record<string, SnapshotModel>
}

/**
 * 快照多久没刷新就提示（不失效）：宁可显示旧价，也不因为过期就静默显示 0。
 * 由 `pricing:sync` 负责刷新，提示里会直接给出命令。
 */
export const SNAPSHOT_STALE_DAYS = 7

export function snapshotPath(provider: string): string {
  const dir = join(homedir(), '.claude', 'pricing-cache')
  return join(dir, `${provider.replace(/[^\w.-]/g, '_')}.json`)
}

function positiveFinite(value: unknown): number | undefined {
  return typeof value === 'number' && Number.isFinite(value) && value >= 0 ? value : undefined
}

function narrowPrice(raw: unknown): SnapshotPrice | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  const miss = positiveFinite(r.inputMissPerMillion)
  const out = positiveFinite(r.outputPerMillion)
  if (miss === undefined || out === undefined) return undefined
  const hit = positiveFinite(r.inputHitPerMillion)
  const write = positiveFinite(r.cacheWritePerMillion)
  return {
    inputMissPerMillion: miss,
    ...(hit !== undefined ? { inputHitPerMillion: hit } : {}),
    outputPerMillion: out,
    ...(write !== undefined ? { cacheWritePerMillion: write } : {}),
  }
}

function narrowTiers(raw: unknown): PricingTier[] | undefined {
  if (!Array.isArray(raw)) return undefined
  const out: PricingTier[] = []
  for (const entry of raw) {
    if (!entry || typeof entry !== 'object') continue
    const e = entry as Record<string, unknown>
    const from = typeof e.from === 'string' ? e.from : undefined
    const to = typeof e.to === 'string' ? e.to : undefined
    const multiplier = positiveFinite(e.multiplier)
    if (!from || !to || multiplier === undefined || multiplier <= 0) continue
    const fromMin = parseHhMm(from)
    const toMin = parseHhMm(to)
    // 与 registry#narrowPricing 同口径：`from === to` 是空窗口，直接丢
    if (fromMin === undefined || toMin === undefined || fromMin === toMin) continue
    const timezone = typeof e.timezone === 'string' ? e.timezone : undefined
    if (timezone && !isValidTimezone(timezone)) continue
    out.push({ from, to, multiplier, ...(timezone ? { timezone } : {}) })
  }
  return out.length > 0 ? out : undefined
}

/** 逐字段校验：坏模型/坏档位直接丢弃，不让它变成「悄悄算错的价」。 */
export function parseSnapshot(raw: unknown): PricingSnapshot | undefined {
  if (!raw || typeof raw !== 'object') return undefined
  const r = raw as Record<string, unknown>
  if (r.schemaVersion !== 1) return undefined
  const rawModels = r.models
  if (!rawModels || typeof rawModels !== 'object') return undefined

  const models: Record<string, SnapshotModel> = {}
  for (const [name, value] of Object.entries(rawModels as Record<string, unknown>)) {
    if (!value || typeof value !== 'object') continue
    const m = value as Record<string, unknown>
    const base = narrowPrice(m.base)
    if (!base) continue
    const source =
      m.source === 'expr' || m.source === 'ratio' || m.source === 'model_price'
        ? m.source
        : undefined
    if (!source) continue
    const timezone = typeof m.timezone === 'string' && isValidTimezone(m.timezone) ? m.timezone : undefined
    const tiers = narrowTiers(m.tiers)
    const calibration =
      m.calibration && typeof m.calibration === 'object'
        ? (m.calibration as SnapshotModel['calibration'])
        : undefined
    models[name] = {
      source,
      ...(typeof m.currency === 'string' ? { currency: m.currency } : {}),
      ...(timezone ? { timezone } : {}),
      base,
      ...(tiers ? { tiers } : {}),
      ...(calibration ? { calibration } : {}),
    }
  }

  const group =
    r.group && typeof r.group === 'object' ? (r.group as PricingSnapshot['group']) : undefined
  return {
    schemaVersion: 1,
    ...(typeof r.provider === 'string' ? { provider: r.provider } : {}),
    ...(typeof r.host === 'string' ? { host: r.host } : {}),
    ...(typeof r.fetchedAt === 'string' ? { fetchedAt: r.fetchedAt } : {}),
    ...(typeof r.quotaPerUsd === 'number' ? { quotaPerUsd: r.quotaPerUsd } : {}),
    ...(group ? { group } : {}),
    models,
  }
}

const cache = new Map<string, PricingSnapshot | undefined>()

/** 读快照（同步、按路径 memoize；文件不存在/损坏 → undefined，不抛）。 */
export function loadSnapshot(provider: string): PricingSnapshot | undefined {
  const path = snapshotPath(provider)
  if (cache.has(path)) return cache.get(path)
  let snapshot: PricingSnapshot | undefined
  try {
    snapshot = parseSnapshot(JSON.parse(readFileSync(path, 'utf8')))
  } catch {
    snapshot = undefined
  }
  cache.set(path, snapshot)
  return snapshot
}

/** 仅供测试与 sync 后刷新用 */
export function clearSnapshotCache(): void {
  cache.clear()
}

/**
 * 快照里的模型价 → `AdapterPricing`（含档位）。模型名支持 `[1m]` 之类的窗口后缀：
 * 先精确匹配，再去掉后缀匹配。
 */
export function snapshotAdapterPricing(
  provider: string,
  model: string,
  options: { snapshot?: PricingSnapshot } = {},
): AdapterPricing | undefined {
  const snapshot = options.snapshot ?? loadSnapshot(provider)
  if (!snapshot) return undefined
  const entry =
    snapshot.models[model] ??
    snapshot.models[model.replace(/\[[^\]]*\]\s*$/, '')] ??
    undefined
  if (!entry) return undefined
  return {
    currency: entry.currency ?? 'USD',
    ...entry.base,
    ...(entry.timezone ? { timezone: entry.timezone } : {}),
    ...(entry.tiers ? { tiers: entry.tiers } : {}),
  }
}
