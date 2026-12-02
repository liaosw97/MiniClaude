import type { BetaUsage as Usage } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'
import type { AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS } from 'src/services/analytics/index.js'
import { logEvent } from 'src/services/analytics/index.js'
import { setHasUnknownModelCost } from '../bootstrap/state.js'
import { isFastModeEnabled } from './fastMode.js'
import { normalizeUsageBuckets, promptTokensOf } from './usageBuckets.js'
import {
  CLAUDE_3_5_HAIKU_CONFIG,
  CLAUDE_3_5_V2_SONNET_CONFIG,
  CLAUDE_3_7_SONNET_CONFIG,
  CLAUDE_HAIKU_4_5_CONFIG,
  CLAUDE_OPUS_4_1_CONFIG,
  CLAUDE_OPUS_4_5_CONFIG,
  CLAUDE_OPUS_4_6_CONFIG,
  CLAUDE_OPUS_4_CONFIG,
  CLAUDE_SONNET_4_5_CONFIG,
  CLAUDE_SONNET_4_6_CONFIG,
  CLAUDE_SONNET_4_CONFIG,
} from './model/configs.js'
import {
  firstPartyNameToCanonical,
  getCanonicalName,
  getDefaultMainLoopModelSetting,
  type ModelShortName,
} from './model/model.js'
import { getCurrentAdapter, resolveActiveProviderName } from 'src/services/api/protocol/registry.js'
import { resolvePricingMultiplier, resolvePricingRates } from 'src/services/api/protocol/pricing-tiers.js'
import { snapshotAdapterPricing, loadSnapshot, SNAPSHOT_STALE_DAYS } from 'src/services/api/protocol/pricing-snapshot.js'
import type { AdapterPricing } from 'src/services/api/protocol/types.js'

// @see https://platform.claude.com/docs/en/about-claude/pricing
export type ModelCosts = {
  inputTokens: number
  outputTokens: number
  promptCacheWriteTokens: number
  promptCacheReadTokens: number
  webSearchRequests: number
}

// Standard pricing tier for Sonnet models: $3 input / $15 output per Mtok
export const COST_TIER_3_15 = {
  inputTokens: 3,
  outputTokens: 15,
  promptCacheWriteTokens: 3.75,
  promptCacheReadTokens: 0.3,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing tier for Opus 4/4.1: $15 input / $75 output per Mtok
export const COST_TIER_15_75 = {
  inputTokens: 15,
  outputTokens: 75,
  promptCacheWriteTokens: 18.75,
  promptCacheReadTokens: 1.5,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing tier for Opus 4.5: $5 input / $25 output per Mtok
export const COST_TIER_5_25 = {
  inputTokens: 5,
  outputTokens: 25,
  promptCacheWriteTokens: 6.25,
  promptCacheReadTokens: 0.5,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Fast mode pricing for Opus 4.6: $30 input / $150 output per Mtok
export const COST_TIER_30_150 = {
  inputTokens: 30,
  outputTokens: 150,
  promptCacheWriteTokens: 37.5,
  promptCacheReadTokens: 3,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing for Haiku 3.5: $0.80 input / $4 output per Mtok
export const COST_HAIKU_35 = {
  inputTokens: 0.8,
  outputTokens: 4,
  promptCacheWriteTokens: 1,
  promptCacheReadTokens: 0.08,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

// Pricing for Haiku 4.5: $1 input / $5 output per Mtok
export const COST_HAIKU_45 = {
  inputTokens: 1,
  outputTokens: 5,
  promptCacheWriteTokens: 1.25,
  promptCacheReadTokens: 0.1,
  webSearchRequests: 0.01,
} as const satisfies ModelCosts

const DEFAULT_UNKNOWN_MODEL_COST = COST_TIER_5_25

/**
 * Get the cost tier for Opus 4.6 based on fast mode.
 */
export function getOpus46CostTier(fastMode: boolean): ModelCosts {
  if (isFastModeEnabled() && fastMode) {
    return COST_TIER_30_150
  }
  return COST_TIER_5_25
}

// @[MODEL LAUNCH]: Add a pricing entry for the new model below.
// Costs from https://platform.claude.com/docs/en/about-claude/pricing
// Web search cost: $10 per 1000 requests = $0.01 per request
export const MODEL_COSTS: Record<ModelShortName, ModelCosts> = {
  [firstPartyNameToCanonical(CLAUDE_3_5_HAIKU_CONFIG.firstParty)]:
    COST_HAIKU_35,
  [firstPartyNameToCanonical(CLAUDE_HAIKU_4_5_CONFIG.firstParty)]:
    COST_HAIKU_45,
  [firstPartyNameToCanonical(CLAUDE_3_5_V2_SONNET_CONFIG.firstParty)]:
    COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_3_7_SONNET_CONFIG.firstParty)]:
    COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_SONNET_4_CONFIG.firstParty)]:
    COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_SONNET_4_5_CONFIG.firstParty)]:
    COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_SONNET_4_6_CONFIG.firstParty)]:
    COST_TIER_3_15,
  [firstPartyNameToCanonical(CLAUDE_OPUS_4_CONFIG.firstParty)]: COST_TIER_15_75,
  [firstPartyNameToCanonical(CLAUDE_OPUS_4_1_CONFIG.firstParty)]:
    COST_TIER_15_75,
  [firstPartyNameToCanonical(CLAUDE_OPUS_4_5_CONFIG.firstParty)]:
    COST_TIER_5_25,
  [firstPartyNameToCanonical(CLAUDE_OPUS_4_6_CONFIG.firstParty)]:
    COST_TIER_5_25,
}

/**
 * Calculates the USD cost based on token usage and model cost configuration
 */
function tokensToUSDCost(modelCosts: ModelCosts, usage: Usage): number {
  return (
    (usage.input_tokens / 1_000_000) * modelCosts.inputTokens +
    (usage.output_tokens / 1_000_000) * modelCosts.outputTokens +
    ((usage.cache_read_input_tokens ?? 0) / 1_000_000) *
      modelCosts.promptCacheReadTokens +
    ((usage.cache_creation_input_tokens ?? 0) / 1_000_000) *
      modelCosts.promptCacheWriteTokens +
    (usage.server_tool_use?.web_search_requests ?? 0) *
      modelCosts.webSearchRequests
  )
}

const ZERO_MODEL_COSTS: ModelCosts = {
  inputTokens: 0,
  outputTokens: 0,
  promptCacheWriteTokens: 0,
  promptCacheReadTokens: 0,
  webSearchRequests: 0,
}

/**
 * A6：provider 价格表（每百万 token）→ ModelCosts。
 *
 * ModelCosts 的字段本身就是"每百万 token 的价格"（tokensToUSDCost 内部再除以 1e6），
 * 所以这里直接透传 per-million 数值，不做单位换算。
 * - inputHitPerMillion 缺省 → 按 inputMissPerMillion（保守，不默认命中免费）
 * - cacheWritePerMillion 缺省 → 0（无写入费率数据时不虚增成本）
 * - multiplier：分时段（峰谷）档位倍数，缺省 1。见 `pricing-tiers.ts`。
 * - promptTokens：本次请求的 prompt 总长，用来选**长度档**（`lengthTiers`）。缺省 → 只用基础价，
 *   与没有长度档时的行为逐位一致（向后兼容）。见 `pricing-tiers.ts#selectLengthTier`。
 * - 两个维度正交：先按长度选价，再乘分时倍率。
 */
export function pricingToModelCosts(
  pricing: AdapterPricing,
  multiplier = 1,
  promptTokens?: number,
): ModelCosts {
  const rates = resolvePricingRates(pricing, promptTokens)
  return {
    inputTokens: rates.inputMissPerMillion * multiplier,
    outputTokens: rates.outputPerMillion * multiplier,
    promptCacheReadTokens: rates.inputHitPerMillion * multiplier,
    promptCacheWriteTokens: rates.cacheWritePerMillion * multiplier,
    webSearchRequests: 0,
  }
}

/**
 * 成本计价币种代码（读当前 provider 价格表的 currency，默认 USD）。
 * 成本数值的口径就是这个币种——外部消费者（statusLine JSON）用它解释数字。
 */
export function getCostCurrencyCode(): string {
  try {
    const configured = getCurrentAdapter().getPricing?.()?.currency
    if (configured) return configured.toUpperCase()
  } catch {
    // settings/registry 不可用时回退 USD
  }
  return 'USD'
}

/** 成本显示币种符号（USD→$、CNY→¥、其它显示代码）。 */
export function getCostCurrencySymbol(): string {
  switch (getCostCurrencyCode()) {
    case 'USD':
      return '$'
    case 'CNY':
    case 'RMB':
      return '¥'
    case 'EUR':
      return '€'
    case 'JPY':
      return '¥'
    default:
      return `${getCostCurrencyCode()} `
  }
}

/**
 * 价目提示只发一次：`getModelCosts` 是每轮都会走的热路径，不去重就会刷屏。
 * 提示意在让人知道「行为不是你以为的那样」，所以文案必须带可执行的下一步。
 */
const pricingWarnings = new Set<string>()

function warnPricingOnce(key: string, message: string): void {
  if (pricingWarnings.has(key)) return
  pricingWarnings.add(key)
  console.warn(message)
}

/** 仅供测试：清空「只提示一次」的记录 */
export function resetPricingWarningsForTests(): void {
  pricingWarnings.clear()
}

/** 配置价被快照遮蔽 → 提示一次，并给出逃生口 */
function warnShadowedConfig(
  providerKey: string,
  model: string,
  configured: AdapterPricing,
  fromSnapshot: AdapterPricing,
): void {
  warnPricingOnce(
    `shadowed:${providerKey}:${model}`,
    `[cost] provider "${providerKey}" 的 ${model} 价格被网关快照覆盖：` +
      `配置 ${formatRates(configured)} → 快照 ${formatRates(fromSnapshot)}；` +
      `要强制用 settings 里的价：adapterConfig.pricingSource = "config"。`,
  )
}

function formatRates(pricing: AdapterPricing): string {
  const hit = pricing.inputHitPerMillion ?? pricing.inputMissPerMillion
  const base = `miss $${pricing.inputMissPerMillion} / hit $${hit} / out $${pricing.outputPerMillion}`
  const length = (pricing.lengthTiers ?? [])
    .map(
      tier =>
        ` >${tier.aboveTokens}: miss $${tier.inputMissPerMillion} / hit $${tier.inputHitPerMillion ?? tier.inputMissPerMillion} / out $${tier.outputPerMillion}`,
    )
    .join('')
  return base + length
}

/**
 * 「遮蔽了配置价」只在**价确实不同**时才值得提示。
 *
 * 容差 0.1%（1e-3），两侧都有实测依据：
 * - 下限：标定噪声。`unit` 学的是 `quota/raw_cost` 的中位数，而 quota 是**取整值**，
 *   实测偏差 8e-6（0.25 → 0.249998）；快照又按 6 位小数存盘（≤ 5e-7）。
 * - 上限：任何需要在意的改价都远大于 0.1%。
 * fp64 的机器精度是 2.2e-16，比这个容差小 12 个数量级——与这里的差异无关。
 */
export const SHADOW_TOLERANCE = 1e-3

function rateEqual(a: number, b: number): boolean {
  const scale = Math.max(Math.abs(a), Math.abs(b))
  if (scale === 0) return true
  return Math.abs(a - b) / scale <= SHADOW_TOLERANCE
}

function tierKey(tier: NonNullable<AdapterPricing['tiers']>[number]): string {
  return `${tier.from}-${tier.to}×${tier.multiplier}@${tier.timezone ?? ''}`
}

/** 长度档同样要参与「两份价是否等价」的比较：档位不同就是真的错价。 */
function lengthTierKey(tier: NonNullable<AdapterPricing['lengthTiers']>[number]): string {
  const hit = tier.inputHitPerMillion ?? tier.inputMissPerMillion
  const write = tier.cacheWritePerMillion ?? 0
  return `${tier.aboveTokens}:${tier.inputMissPerMillion}/${hit}/${tier.outputPerMillion}/${write}`
}

/**
 * 两份价目是否等价（容差内）。计价口径必须与 `pricingToModelCosts` 一致：
 * hit 缺省 = miss、cacheWrite 缺省 = 0；币种/档位/时区也算在内（档位错一样是错价）。
 */
export function isSamePricing(a: AdapterPricing, b: AdapterPricing): boolean {
  if ((a.currency ?? 'USD').toUpperCase() !== (b.currency ?? 'USD').toUpperCase()) return false
  const pairs: Array<[number, number]> = [
    [a.inputMissPerMillion, b.inputMissPerMillion],
    [a.inputHitPerMillion ?? a.inputMissPerMillion, b.inputHitPerMillion ?? b.inputMissPerMillion],
    [a.outputPerMillion, b.outputPerMillion],
    [a.cacheWritePerMillion ?? 0, b.cacheWritePerMillion ?? 0],
  ]
  if (!pairs.every(([x, y]) => rateEqual(x, y))) return false

  if ((a.timezone ?? '') !== (b.timezone ?? '')) return false
  const ta = (a.tiers ?? []).map(tierKey).sort()
  const tb = (b.tiers ?? []).map(tierKey).sort()
  if (ta.length !== tb.length || !ta.every((key, index) => key === tb[index])) return false
  const la = (a.lengthTiers ?? []).map(lengthTierKey).sort()
  const lb = (b.lengthTiers ?? []).map(lengthTierKey).sort()
  return la.length === lb.length && la.every((key, index) => key === lb[index])
}

/** 快照过期 → 提示一次（不失效：宁可显示旧价，也不因为过期就静默变成 0 成本） */
function warnStaleSnapshot(providerKey: string, now = Date.now()): void {
  const fetchedAt = loadSnapshot(providerKey)?.fetchedAt
  if (!fetchedAt) return
  const fetched = Date.parse(fetchedAt)
  if (!Number.isFinite(fetched)) return
  const ageDays = Math.floor((now - fetched) / 86_400_000)
  if (ageDays < SNAPSHOT_STALE_DAYS) return
  warnPricingOnce(
    `stale:${providerKey}`,
    `[cost] provider "${providerKey}" 的价格快照已 ${ageDays} 天未刷新（fetchedAt ${fetchedAt}）；` +
      `跑 bun run pricing:sync 更新。`,
  )
}

/**
 * 两处都没有价 → 提示一次。
 *
 * 这是「成本显示为 0」最容易被误当成 bug 的形态：没有报错、没有标记，只有一条 0。
 * 文案必须同时给出两条可执行的下一步，否则用户只能去翻代码。
 */
function warnUnpriced(providerKey: string, model: string): void {
  warnPricingOnce(
    `unpriced:${providerKey}:${model}`,
    `[cost] provider "${providerKey}" 的 ${model} 没有价格来源（网关快照与 settings.pricing 都没有），` +
      `成本显示为 0；跑 bun run pricing:sync，或在 adapterConfig.pricing 里配置价目。`,
  )
}

export function getModelCosts(model: string, usage: Usage): ModelCosts {
  // 非 Anthropic 路径的价目来源顺序（设计见 docs/2026-11-23-gateway-pricing-design.md）：
  //   1. 网关价格快照（`bun run pricing:sync` 生成，价目来自 /api/pricing + /api/ratio_config）
  //   2. settings 里的静态价表（接口拿不到时的兜底；`pricingSource: "config"` 可强制只用它）
  //   3. 都没有 → 零成本（既有行为，不猜）
  try {
    const adapter = getCurrentAdapter()
    // 快照按 **settings 里的 provider 名**（如 keketoken）存盘；`adapter.providerName` 是
    // 常量（'OpenAI Compatible'），直接拿它查会永远 miss。只拿它当最后的兜底。
    const providerKey = resolveActiveProviderName() ?? adapter.providerName
    // P4：快照会**遮蔽** settings 价，所以来源必须可显式关掉，且遮蔽时要看得见
    const source = adapter.getPricingSource?.() ?? 'snapshot'
    const configured = adapter.getPricing?.(model)
    const fromSnapshot =
      source === 'snapshot' ? snapshotAdapterPricing(providerKey, model) : undefined
    if (fromSnapshot) {
      // 价一样（在标定噪声内）就不算「遮蔽」：用户改的东西本来就没生效可言
      if (configured && !isSamePricing(fromSnapshot, configured)) {
        warnShadowedConfig(providerKey, model, configured, fromSnapshot)
      }
      warnStaleSnapshot(providerKey)
    }
    const pricing = fromSnapshot ?? configured
    if (pricing) {
      // 两个正交维度：先按 prompt 长度选四档单价，再乘分时（峰谷）倍率。
      // prompt 长度取去重后的 prompt 侧总量（miss + hit + creation），网关的 `len` 也是这个口径。
      return pricingToModelCosts(
        pricing,
        resolvePricingMultiplier(pricing),
        promptTokensOf(usage),
      )
    }
    if (adapter.protocolType !== 'anthropic') {
      // 非 anthropic 且两处都没价：0 成本 + 提示（不让「显示 0」静默成一个谜）
      warnUnpriced(providerKey, model)
      return ZERO_MODEL_COSTS
    }
  } catch {}

  const shortName = getCanonicalName(model)

  // Check if this is an Opus 4.6 model with fast mode active.
  if (
    shortName === firstPartyNameToCanonical(CLAUDE_OPUS_4_6_CONFIG.firstParty)
  ) {
    const isFastMode = usage.speed === 'fast'
    return getOpus46CostTier(isFastMode)
  }

  const costs = MODEL_COSTS[shortName]
  if (!costs) {
    trackUnknownModelCost(model, shortName)
    return (
      MODEL_COSTS[getCanonicalName(getDefaultMainLoopModelSetting())] ??
      DEFAULT_UNKNOWN_MODEL_COST
    )
  }
  return costs
}

function trackUnknownModelCost(model: string, shortName: ModelShortName): void {
  logEvent('tengu_unknown_model_cost', {
    model: model as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
    shortName:
      shortName as AnalyticsMetadata_I_VERIFIED_THIS_IS_NOT_CODE_OR_FILEPATHS,
  })
  setHasUnknownModelCost()
}

// Calculate the cost of a query in US dollars.
// If the model's costs are not found, use the default model's costs.
export function calculateUSDCost(resolvedModel: string, usage: Usage): number {
  const modelCosts = getModelCosts(resolvedModel, usage)
  // 去重后再计价：网关双写 prompt 时，cache_creation 会按 cacheWrite 单价多收一档
  return tokensToUSDCost(modelCosts, normalizeUsageBuckets(usage))
}

/**
 * Calculate cost from raw token counts without requiring a full BetaUsage object.
 * Useful for side queries (e.g. classifier) that track token counts independently.
 */
export function calculateCostFromTokens(
  model: string,
  tokens: {
    inputTokens: number
    outputTokens: number
    cacheReadInputTokens: number
    cacheCreationInputTokens: number
  },
): number {
  const usage: Usage = {
    input_tokens: tokens.inputTokens,
    output_tokens: tokens.outputTokens,
    cache_read_input_tokens: tokens.cacheReadInputTokens,
    cache_creation_input_tokens: tokens.cacheCreationInputTokens,
  } as Usage
  return calculateUSDCost(model, usage)
}

function formatPrice(price: number): string {
  // Format price: integers without decimals, others with 2 decimal places
  // e.g., 3 -> "$3", 0.8 -> "$0.80", 22.5 -> "$22.50"
  if (Number.isInteger(price)) {
    return `$${price}`
  }
  return `$${price.toFixed(2)}`
}

/**
 * Format model costs as a pricing string for display
 * e.g., "$3/$15 per Mtok"
 */
export function formatModelPricing(costs: ModelCosts): string {
  return `${formatPrice(costs.inputTokens)}/${formatPrice(costs.outputTokens)} per Mtok`
}

/**
 * Get formatted pricing string for a model
 * Accepts either a short name or full model name
 * Returns undefined if model is not found
 */
export function getModelPricingString(model: string): string | undefined {
  const shortName = getCanonicalName(model)
  const costs = MODEL_COSTS[shortName]
  if (!costs) return undefined
  return formatModelPricing(costs)
}
