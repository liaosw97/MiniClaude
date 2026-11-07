import chalk from 'chalk'
import * as React from 'react'
import type { LocalJSXCommandCall } from '../../types/command.js'
import { useSetAppState } from '../../state/AppState.js'
import { getSettingsForSource, getInitialSettings } from '../../utils/settings/settings.js'
import { logEvent } from '../../services/analytics/index.js'
import type { ProviderConfig } from '../../utils/settings/types.js'
import { getCurrentAdapter, getCurrentProtocolResolution, initAdapters } from '../../services/api/protocol/registry.js'
import type { ProtocolFeature } from '../../services/api/protocol/adapter.js'
import { activateProvider, getActiveProviderName } from './providerActivation.js'
import {
  isProviderTypeValid,
  resolveProtocolWithSource,
  VALID_PROVIDER_TYPES,
  type ResolvableProviderType,
} from './resolve.js'

function ProviderSwitch({
  onDone,
  providerName,
  provider,
  sessionOnly,
}: {
  onDone: (message: string) => void
  providerName: string
  provider: ProviderConfig
  sessionOnly: boolean
}) {
  const setAppState = useSetAppState()

  React.useEffect(() => {
    // 激活已在 call 中同步完成（activateProvider）；此处仅负责 HUD 与结果展示。
    // Update HUD model display
    if (provider.model) {
      setAppState(prev => ({
        ...prev,
        mainLoopModel: provider.model!,
        mainLoopModelForSession: null,
      }))
    } else {
      // 无 model 字段的 provider：显式重置主循环模型（→ onChangeAppState 清除
      // 落盘的 settings.model + override），避免保留上一家 provider 的模型名
      // 造成跨供应商 404（docs/openai-provider-guide.md §4.2 #7）。
      setAppState(prev => ({
        ...prev,
        mainLoopModel: null,
        mainLoopModelForSession: null,
      }))
    }

    logEvent('tengu_provider_switched', {
      provider: providerName as any,
      model: provider.model as any,
    })

    const scope = sessionOnly ? ' (this session only)' : ''
    const desc = provider.description ? ` (${provider.description})` : ''
    const env = provider.env || {}

    // 显示协议类型和可用特性
    let protocolInfo = ''
    try {
      const adapter = getCurrentAdapter()
      const features: ProtocolFeature[] = ['thinking', 'cache_control', 'tool_search', 'streaming', 'image_input', 'parallel_tool_use']
      const supportedFeatures = features.filter(f => adapter.supports(f)).join(', ')
      const resolution = getCurrentProtocolResolution()
      const inferred =
        resolution.source === 'host' ? '（由 base_url host 推断，配置未声明 type）' : ''
      protocolInfo = `\n  protocol: ${adapter.protocolType}${inferred}\n  features: ${supportedFeatures}`

      // 协议是猜出来的 → 提示可能的协议错配（Anthropic 格式网关会被误翻成 Chat Completions）
      if (resolution.source === 'host') {
        protocolInfo += `\n\n注意: 该 provider 未声明 type，协议是按 base_url host 推断的。若端点是 Anthropic Messages 格式（LiteLLM / anthropic-compatible 代理等），请配置 type: "anthropic"（firstParty 为兼容写法），否则请求会 404。`
      } else if (resolution.source === 'default') {
        // #8.1：具名 provider 漏写 type → 已按原生 anthropic 处理（不再猜）
        protocolInfo += `\n\n注意: 该 provider 未声明 type，已按 anthropic（原生 Messages 格式）处理。若端点是 OpenAI 兼容（Chat Completions），请配置 type: "openai-compatible"，否则请求会 400。`
      }

      // 非 Anthropic 路径提示能力差异
      if (adapter.protocolType !== 'anthropic' && !provider.suppressProviderWarnings) {
        protocolInfo += `\n\n注意: ${adapter.providerName} 不支持 Anthropic 专有功能（thinking/cache_control/beta_headers），相关功能已静默禁用。`
      }
    } catch {
      protocolInfo = '\n  protocol: unknown'
    }

    onDone(
      `Switched to ${chalk.bold(providerName)}${desc}${scope}\n` +
        `  model: ${chalk.bold(provider.model || 'N/A')}\n` +
        `  base_url: ${env.ANTHROPIC_BASE_URL || 'N/A'}${protocolInfo}`,
    )
  }, [])

  return null
}

function ProviderList({
  onDone,
  providers,
}: {
  onDone: (message: string) => void
  providers: Record<string, ProviderConfig>
}) {
  React.useEffect(() => {
    const activeProviderName = getActiveProviderName()
    const lines: string[] = ['Available providers:']

    // 获取当前适配器协议信息
    let currentProtocol = 'unknown'
    try {
      currentProtocol = getCurrentAdapter().protocolType
    } catch {}

    for (const [name, config] of Object.entries(providers)) {
      const env = config.env || {}
      // 激活态：activeProvider 优先；兼容无 activeProvider 的旧配置时按 baseUrl 兜底
      const isActive =
        activeProviderName === name ||
        (activeProviderName === null &&
          (process.env.ANTHROPIC_BASE_URL || '') === (env.ANTHROPIC_BASE_URL || ''))
      const marker = isActive ? chalk.green(' (active)') : ''
      const desc = config.description ? ` — ${config.description}` : ''
      const typeInfo = config.type
        ? `, type: ${config.type}`
        : (() => {
            // #8.1：具名 provider 未声明 type 时不再按 host 推断 → 按原生 anthropic 处理
            const resolved = resolveProtocolWithSource(undefined, env.ANTHROPIC_BASE_URL, {
              allowHostInference: false,
            })
            return `, type: (未声明 → ${resolved.protocol}，请显式声明)`
          })()
      lines.push(
        `  ${chalk.bold(name)}${marker}${desc}\n` +
          `    model: ${config.model || 'N/A'}\n` +
          `    base_url: ${env.ANTHROPIC_BASE_URL || 'N/A'}${typeInfo}`,
      )
    }

    // 显示当前协议信息
    try {
      const adapter = getCurrentAdapter()
      const features: ProtocolFeature[] = ['thinking', 'cache_control', 'tool_search', 'streaming', 'image_input', 'parallel_tool_use']
      const supportedFeatures = features.filter(f => adapter.supports(f)).join(', ')
      const resolution = getCurrentProtocolResolution()
      const inferred =
        resolution.source === 'host' ? '（由 base_url host 推断）' : ''
      lines.push('')
      lines.push(`Current protocol: ${currentProtocol}${inferred}`)
      lines.push(`Features: ${supportedFeatures}`)
    } catch {
      lines.push('')
      lines.push(`Current protocol: ${currentProtocol}`)
    }

    onDone(lines.join('\n'))
  }, [])

  return null
}

export const call: LocalJSXCommandCall = async (onDone, _context, args) => {
  const raw = args?.trim() || ''

  // Parse --session and --type flags
  let sessionOnly = false
  let typeOverride: string | undefined
  let providerArg = raw
  if (raw.includes('--session')) {
    sessionOnly = true
    providerArg = providerArg.replace('--session', '').trim()
  } else if (raw.includes('-s')) {
    sessionOnly = true
    providerArg = providerArg.replace('-s', '').trim()
  }
  if (raw.includes('--type')) {
    const typeMatch = raw.match(/--type\s+(\S+)/)
    if (typeMatch && typeMatch[1]) {
      typeOverride = typeMatch[1]
    }
    providerArg = providerArg.replace(/--type\s+\S+/, '').trim()
  }

  const userSettings = getSettingsForSource('userSettings')
  const providers = (userSettings?.providers ||
    getInitialSettings().providers) as Record<string, ProviderConfig> | undefined

  if (!providers || Object.keys(providers).length === 0) {
    onDone(
      'No providers configured. Add a "providers" section to ~/.claude/settings.json:\n' +
        '  "providers": {\n' +
        '    "my-provider": {\n' +
        '      "env": { "ANTHROPIC_BASE_URL": "...", "ANTHROPIC_AUTH_TOKEN": "..." },\n' +
        '      "model": "...",\n' +
        '      "description": "..."\n' +
        '    }\n' +
        '  }',
    )
    return
  }

  if (!providerArg) {
    return <ProviderList onDone={onDone} providers={providers} />
  }

  const provider = providers[providerArg]
  if (!provider) {
    onDone(
      `Unknown provider "${providerArg}". Available: ${Object.keys(providers).join(', ')}`,
    )
    return
  }

  // --type 校验合法值（resolve.ts 单一来源，问题 #14）；仅本进程生效、不落盘。
  // validatedTypeOverride 保存经类型守卫收窄的结果（TS 无法跨块传播 isProviderTypeValid 收窄）。
  let validatedTypeOverride: ResolvableProviderType | undefined
  if (typeOverride) {
    if (!isProviderTypeValid(typeOverride)) {
      onDone(
        `Invalid provider type "${typeOverride}". Valid types: ${VALID_PROVIDER_TYPES.join(', ')}`,
      )
      return
    }
    validatedTypeOverride = typeOverride
  }

  // 激活（写 activeProvider / host 路由 / env 注入 / --type 会话态都收敛到 providerActivation.ts，
  // --type 的 CLAUDE_CODE_API_PROVIDER 由激活服务统一管理并在下次激活时清理 —— 问题 #30）
  const result = activateProvider(providerArg, provider, { sessionOnly, typeOverride: validatedTypeOverride })
  if (result.error) {
    onDone(result.error)
    return
  }

  // 重建适配器注册（幂等）
  initAdapters()

  // 展示用 provider：--type 覆盖时仅用于 UI，不写回配置
  const displayProvider: ProviderConfig =
    typeOverride && (VALID_PROVIDER_TYPES as readonly string[]).includes(typeOverride)
      ? { ...provider, type: typeOverride as ResolvableProviderType }
      : provider

  return (
    <ProviderSwitch
      onDone={onDone}
      providerName={providerArg}
      provider={displayProvider}
      sessionOnly={sessionOnly}
    />
  )
}