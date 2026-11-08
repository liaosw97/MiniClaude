// MiniClaude/src/migrations/materializeProviderTypes.ts
//
// #8.1 迁移：把「按 base_url host 推断出来的协议」固化成显式 `providers.<name>.type`。
//
// 背景：解析层过去对具名 provider 也会走 host 启发式（非官方 host → openai-compatible）。
// #8.1 决定改为「显式声明制」，但直接切换会让「只配了 ANTHROPIC_BASE_URL 的 OpenAI 兼容
// 用户」从 openai-compatible 突然变成 anthropic（原生 Messages 打到 Chat Completions 端点）。
// 因此先用本迁移把**当前推断结果**写回配置：升级前后行为完全一致，之后解析层不再猜。
//
// 只处理 type 缺失的 provider；显式声明（含 auto / firstParty / openai-compatible / gemini /
// bedrock）一律不动。写回走 updateSettingsForSource（内部会失效 settings 缓存）。

export const PROVIDER_TYPE_MIGRATION_VERSION = 12

import { resolveProtocolWithSource } from '../commands/provider/resolve.js'
import { logForDebugging } from '../utils/debug.js'
import { logError } from '../utils/log.js'
import {
  getSettingsForSource,
  updateSettingsForSource,
} from '../utils/settings/settings.js'

interface MaterializableProvider {
  type?: string
  env?: Record<string, string>
  [key: string]: unknown
}

export function materializeProviderTypes(): void {
  try {
    const userSettings = getSettingsForSource('userSettings')
    const providers = userSettings?.providers as
      | Record<string, MaterializableProvider>
      | undefined
    if (!providers || typeof providers !== 'object') return

    let changed = false
    const nextProviders: Record<string, MaterializableProvider> = {}

    for (const [name, config] of Object.entries(providers)) {
      if (!config || typeof config !== 'object') {
        nextProviders[name] = config
        continue
      }
      // 只处理**完全缺失 type** 的 provider。
      // 显式 `type: 'auto'` 是用户「跟随 CLAUDE_CODE_API_PROVIDER」的声明，不能被固化：
      // 固化后写回的显式 type 会反过来覆盖环境变量，破坏 auto 语义（#8.2）。
      if (config.type !== undefined) {
        nextProviders[name] = config
        continue
      }

      // 用该 provider 自己的 baseUrl 判定（未配则回落到进程 env，与激活后一致）
      const baseUrl = config.env?.ANTHROPIC_BASE_URL ?? process.env.ANTHROPIC_BASE_URL
      const resolved = resolveProtocolWithSource(undefined, baseUrl)
      // 内部协议名 → 配置名（anthropic 在配置层写作 firstParty）
      const materializedType =
        resolved.protocol === 'anthropic' ? 'firstParty' : resolved.protocol

      nextProviders[name] = { ...config, type: materializedType }
      changed = true
      logForDebugging(
        `[migrate] providers.${name}.type 固化为 "${materializedType}"（推断来源: ${resolved.source}）`,
      )
    }

    if (!changed) return

    const result = updateSettingsForSource('userSettings', {
      ...userSettings,
      providers: nextProviders,
    } as Parameters<typeof updateSettingsForSource>[1])
    if (result.error) {
      logError(
        new Error(`Failed to materialize provider types: ${result.error.message}`),
      )
    }
  } catch (error) {
    // 迁移失败不阻断启动：解析层仍有告警兜底
    logError(new Error(`Failed to materialize provider types: ${error}`))
  }
}
