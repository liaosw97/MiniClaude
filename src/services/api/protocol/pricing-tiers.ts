// MiniClaude/src/services/api/protocol/pricing-tiers.ts
//
// 分时段（峰谷）价格档位。
//
// 背景：目标网关对同一模型的计价按北京时间分档 —— 09:00–12:00 与 14:00–18:00 是
// peak（单价 ×2），其余时段 offpeak。客户端价格表原先只能存一组数，白天算出来的
// 成本是实际的一半。档位表把这件事显式化：基础价 = 窗口外的价格，命中窗口再乘
// multiplier。
//
// 设计取舍：
// - 纯函数、无依赖、可注入 `at`，便于测试边界（不依赖真实时钟）。
// - 时区用 IANA 名（如 Asia/Shanghai）：网关的档位是按**它自己的**时区定义的，
//   与本机时区无关，因此不能拿 `Date#getHours()` 顶替。
// - 窗口是半开区间 `[from, to)`；`from > to` 视为跨天（如 22:00–06:00）。
// - 多个窗口同时命中时取**第一个**（配置写重叠属于配置错误，校验层不拦，但行为确定）。
//
// 另有一类档位是**按 prompt 长度**（网关 `billing_expr` 的 `len` 分支，如 gpt-6.1-sol
// 的 `len <= 272000 ? 常规价 : 超长价`）。它与分时档位正交：先由 `selectLengthTier` /
// `resolvePricingRates` 选出四档单价，再由 `resolvePricingMultiplier` 给时刻倍率，
// 调用方相乘。方向约定与分时相反（base = `len <= N` 的常规价），见
// `types.ts#PricingLengthTier` 的注释。
import type { AdapterPricing, PricingLengthTier, PricingTier } from './types.js'

const HH_MM = /^([01]\d|2[0-3]):([0-5]\d)$/

/** `'HH:MM'`（24 小时制）→ 当天的分钟数；非法返回 undefined。 */
export function parseHhMm(value: string): number | undefined {
  const match = HH_MM.exec(value.trim())
  if (!match) return undefined
  return Number(match[1]) * 60 + Number(match[2])
}

/** IANA 时区名是否可用（Intl 抛 RangeError 即非法）。 */
export function isValidTimezone(timezone: string): boolean {
  try {
    new Intl.DateTimeFormat('en-GB', { timeZone: timezone }).format(new Date(0))
    return true
  } catch {
    return false
  }
}

/**
 * `at` 在指定时区里当天的分钟数（0–1439）。时区缺省用本机时区。
 * 注：`hour12: false` 在部分 ICU 版本会把午夜格式化成 "24"，取模兜住。
 */
export function minutesOfDay(at: Date, timezone?: string): number {
  if (!timezone) {
    return at.getHours() * 60 + at.getMinutes()
  }
  const parts = new Intl.DateTimeFormat('en-GB', {
    timeZone: timezone,
    hour: '2-digit',
    minute: '2-digit',
    hour12: false,
  }).formatToParts(at)
  const hour = Number(parts.find(part => part.type === 'hour')?.value ?? '0')
  const minute = Number(parts.find(part => part.type === 'minute')?.value ?? '0')
  return ((hour % 24) + 24) % 24 * 60 + minute
}

/**
 * 给定分钟数是否落在档位窗口内。`from === to` 视为空窗口（校验层也应拦下
 * ——见 `registry.ts#narrowPricing`），返回 false 而不是"全天"。
 */
export function isWithinTier(tier: PricingTier, minutes: number): boolean {
  const from = parseHhMm(tier.from)
  const to = parseHhMm(tier.to)
  if (from === undefined || to === undefined || from === to) return false
  if (from < to) return minutes >= from && minutes < to
  // 跨天窗口：22:00–06:00
  return minutes >= from || minutes < to
}

/**
 * 当前时刻应使用的价格倍数。没有档位 → 1。
 * `at` 默认取当前时间；测试务必显式传值。
 */
export function resolvePricingMultiplier(
  pricing: Pick<AdapterPricing, 'tiers' | 'timezone'>,
  at: Date = new Date(),
): number {
  const tiers = pricing.tiers
  if (!tiers || tiers.length === 0) return 1
  for (const tier of tiers) {
    const timezone = tier.timezone ?? pricing.timezone
    if (isWithinTier(tier, minutesOfDay(at, timezone))) return tier.multiplier
  }
  return 1
}

// ---------------------------------------------------------------------------
// 长度档（`len <= N ? A : B`）
// ---------------------------------------------------------------------------

/**
 * 按 prompt 长度选出应该生效的长度档；没有档位/长度未知/未超过任何阈值 → undefined（用 base）。
 *
 * 比较是**严格大于**：网关表达式写的是 `len <= 272000 ? A : B`，所以 272000 落 A（base）、
 * 272001 才落 B（本档）。边界由 `tests/services/api/protocol/pricing-tiers.test.ts` 锁住。
 *
 * 多个档同时命中时取 `aboveTokens` **最大**的那个（档位表按 0-272k / 272k-1M / >1M 排列时，
 * 语义才是「最后跨越的那个阈值」）；配置写无序也不影响结果，不依赖数组顺序。
 */
export function selectLengthTier(
  pricing: Pick<AdapterPricing, 'lengthTiers'>,
  promptTokens: number | undefined,
): PricingLengthTier | undefined {
  const tiers = pricing.lengthTiers
  if (!tiers || tiers.length === 0) return undefined
  if (promptTokens === undefined || !Number.isFinite(promptTokens) || promptTokens <= 0) return undefined
  let best: PricingLengthTier | undefined
  for (const tier of tiers) {
    if (promptTokens > tier.aboveTokens && (!best || tier.aboveTokens > best.aboveTokens)) {
      best = tier
    }
  }
  return best
}

/** 已补全缺省值的一组单价（hit 缺省 = miss、write 缺省 = 0），用于直接乘 token 数。 */
export type ResolvedPricingRates = {
  inputMissPerMillion: number
  inputHitPerMillion: number
  outputPerMillion: number
  cacheWritePerMillion: number
  /** 生效的长度档阈值（`promptTokens > aboveTokens`）；没走长度档时没有该字段 */
  aboveTokens?: number
}

/**
 * 长度档 → 实际单价（长度维度的唯一求值入口）。
 * **不含**分时倍率：那是另一个维度，由 `resolvePricingMultiplier` 单独给，调用方相乘
 * （见 `modelCost.ts#pricingToModelCosts`）。两个维度互不影响正是本设计的验收要求。
 *
 * 四个字段的缺省值一律跟着**生效的那一档**走（hit = 本档 miss、write = 0），
 * 不能跨档回落到 base——否则 miss 用档位价、hit 用 base 价，与
 * `types.ts#PricingLengthTier` 的声明、`modelCost.ts#lengthTierKey` 的等价判定都会打架。
 */
export function resolvePricingRates(
  pricing: AdapterPricing,
  promptTokens: number | undefined,
): ResolvedPricingRates {
  const tier = selectLengthTier(pricing, promptTokens)
  const miss = tier?.inputMissPerMillion ?? pricing.inputMissPerMillion
  return {
    inputMissPerMillion: miss,
    // 缺省口径（hit = 本档 miss、write = 0）必须跟着**生效的那一档**走：
    // 档位生效时不能再回落到 base 的 hit（否则 hit 用了 base 价、miss 用了档位价，
    // 与 `types.ts#PricingLengthTier` 的声明和 `modelCost.ts#lengthTierKey` 的等价判定都不一致）。
    inputHitPerMillion: tier ? (tier.inputHitPerMillion ?? miss) : (pricing.inputHitPerMillion ?? miss),
    outputPerMillion: tier?.outputPerMillion ?? pricing.outputPerMillion,
    cacheWritePerMillion: tier ? (tier.cacheWritePerMillion ?? 0) : (pricing.cacheWritePerMillion ?? 0),
    ...(tier ? { aboveTokens: tier.aboveTokens } : {}),
  }
}
