// MiniClaude/src/services/api/protocol/types.ts

export interface TextContent { type: 'text'; text: string; cacheControl?: { type: 'ephemeral' } }
export interface ToolUseContent { type: 'tool_use'; id: string; name: string; input: Record<string, unknown> }
export interface ToolResultContent { type: 'tool_result'; toolUseId: string; content: ContentBlock[]; isError?: boolean } // 有意递归：ContentBlock 包含 ToolResultContent
export interface ThinkingContent { type: 'thinking'; thinking: string; signature?: string }

/** A2：图片块（仿 Anthropic 形状；source.data 存 base64 data 或 URL，取决于 source.type） */
export interface ImageContent {
  type: 'image'
  source: { type: 'base64' | 'url'; media_type?: string; data?: string }
}

export type ContentBlock = TextContent | ToolUseContent | ToolResultContent | ThinkingContent | ImageContent

export interface UnifiedMessage { role: 'user' | 'assistant' | 'system'; content: ContentBlock[]; name?: string } // role 'system' 为 OpenAI Chat API 兼容预备，Anthropic 中 system 为顶层参数
export interface UnifiedTool { name: string; description: string; inputSchema: Record<string, unknown>; deferLoading?: boolean }

export interface Usage { inputTokens: number; outputTokens: number; cacheCreationTokens?: number; cacheReadTokens?: number }

/**
 * A6：provider 价格表（**每百万 token** 计价，单位由 `currency` 说明）。
 *
 * 与 `scripts/run-cache-prefix-experiment.ts` / `docs/cache/*.json` 的费率同口径，
 * 避免"每 token 小数"（0.5e-6）写法。OpenAI 兼容路线用它让 cost-tracker 产出非零成本；
 * Anthropic 路径仍走 `src/utils/modelCost.ts` 的内置 MODEL_COSTS。
 */
export interface PricingTier {
  /** 'HH:MM'（24 小时制，含） */
  from: string
  /** 'HH:MM'（不含）；`from > to` 视为跨天窗口（如 22:00–06:00） */
  to: string
  /** 命中窗口时三项单价同时乘的倍数（必须 > 0） */
  multiplier: number
  /** 覆盖顶层 timezone（窗口跨时区时才需要） */
  timezone?: string
}

export interface AdapterPricing {
  /** 计价币种（ISO 代码或 CNY/USD 等；仅影响成本显示符号，默认 USD） */
  currency?: string
  /** 未命中缓存的输入（OpenAI prompt_tokens 扣掉 hit/creation 后的部分） */
  inputMissPerMillion: number
  /** 命中缓存的输入；缺省按 inputMissPerMillion 计（保守，不默认免费） */
  inputHitPerMillion?: number
  /** 输出 */
  outputPerMillion: number
  /** 缓存写入；缺省 0（无写入费率数据时不虚增成本，需在报告中注明） */
  cacheWritePerMillion?: number
  /**
   * 分时段（峰谷）档位：基础价视为窗口外的价格，命中窗口再乘 multiplier。
   * 实测目标网关：`deepseek-v4.1-flash` 在 `Asia/Shanghai` 的 09:00–12:00 与
   * 14:00–18:00 为 peak（×2），其余 offpeak（计划文档 §4.10）。
   */
  tiers?: PricingTier[]
  /**
   * `tiers` 的默认 IANA 时区。**网关的档位按它自己的时区定义**，与本机时区无关；
   * 跨时段计费时必须显式写，否则按本机时区解释（会算错）。
   */
  timezone?: string
}

/**
 * 价目来源开关（provider 级，`adapterConfig.pricingSource`）。
 *
 * - `'snapshot'`（默认）：`pricing:sync` 从网关接口生成的价格快照优先，`settings.pricing` 作兜底；
 * - `'config'`：只用 `settings.pricing` 的静态价（快照写错/网关改价时的逃生口）。
 *
 * 为什么要开关：快照一旦存在就会**遮蔽**用户在 settings 里写的价，改 settings 不生效
 * 且没有任何提示——这比「价不对」更难排。见 docs/2026-11-23-gateway-pricing-design.md §6。
 */
export type PricingSource = 'snapshot' | 'config'

export type UnifiedStreamEvent =
  | { type: 'text'; delta: string }
  | { type: 'tool_use_start'; id: string; name: string; input: Record<string, unknown> }
  | { type: 'tool_use_delta'; id: string; delta: Record<string, unknown> }
  | { type: 'tool_use_stop'; id: string }
  | { type: 'thinking'; delta: string; signature?: string }
  | { type: 'message_start'; id: string; model: string }
  | { type: 'message_delta'; stopReason?: string; usage?: Usage }
  | { type: 'error'; error: Error; requestId?: string }

export interface AdapterRequest {
  messages: UnifiedMessage[]
  system: string[]
  tools: UnifiedTool[]
  model: string
  maxTokens: number
  temperature?: number
  /** adaptive = 无 budget（claude.ts 对 adaptive 模型下发 {type:'adaptive'}）；enabled 保留 budget */
  thinking?: { type: 'enabled' | 'adaptive'; budgetTokens?: number }
  /** A1：Claude effort 等级（low/medium/high/max，来自 output_config.effort），映射为 OpenAI reasoning_effort */
  effort?: string
  /** A3：结构化输出 JSON schema 字符串（来自 output_config.format） */
  outputFormat?: string
  toolChoice?: { type: 'auto' | 'any' | 'none' } | { type: 'tool'; name: string }
  stream: boolean
  signal?: AbortSignal
}

export interface UnifiedResponse {
  message: UnifiedMessage
  stopReason: string | null
  usage: Usage
  model: string
  id: string
}