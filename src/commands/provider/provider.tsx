import chalk from 'chalk'
import * as React from 'react'
import type { LocalJSXCommandCall } from '../../types/command.js'
import { useSetAppState } from '../../state/AppState.js'
import { updateSettingsForSource } from '../../utils/settings/settings.js'
import { getInitialSettings } from '../../utils/settings/settings.js'
import { getSettingsForSource } from '../../utils/settings/settings.js'
import { applyConfigEnvironmentVariables } from '../../utils/managedEnv.js'
import { logEvent } from '../../services/analytics/index.js'
import type { ProviderConfig } from '../../utils/settings/types.js'
import { initAdapters, getCurrentAdapter } from '../../services/api/protocol/registry.js'
import type { ProtocolFeature } from '../../services/api/protocol/adapter.js'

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
    if (sessionOnly) {
      // Session-only: inject env vars directly into process.env without writing to disk.
      // Only affects the current window, not other sessions.
      Object.assign(process.env, provider.env)
    } else {
      // Global: persist to settings.json for all windows
      const settingsUpdate: Record<string, unknown> = {
        env: provider.env,
      }

      if (provider.model) {
        settingsUpdate.model = provider.model
      }

      if (provider.defaultModels) {
        const models: Record<string, string> = {}
        if (provider.defaultModels.sonnet) models.sonnet = provider.defaultModels.sonnet
        if (provider.defaultModels.haiku) models.haiku = provider.defaultModels.haiku
        if (provider.defaultModels.opus) models.opus = provider.defaultModels.opus
        if (Object.keys(models).length > 0) {
          settingsUpdate.defaultModels = models
        }
      }

      const result = updateSettingsForSource('userSettings', settingsUpdate as any)
      if (result.error) {
        onDone(`Failed to switch provider: ${result.error.message}`)
        return
      }

      // Hot-reload env vars so next API call uses the new endpoint
      applyConfigEnvironmentVariables()
    }

    // 重建适配器注册
    initAdapters()

    // Update HUD model display
    if (provider.model) {
      setAppState(prev => ({
        ...prev,
        mainLoopModel: provider.model!,
        mainLoopModelForSession: null,
      }))
    }

    logEvent('tengu_provider_switched', {
      provider: providerName as any,
      model: provider.model as any,
    })

    const scope = sessionOnly ? ' (this session only)' : ''
    const desc = provider.description ? ` (${provider.description})` : ''

    // 显示协议类型和可用特性
    let protocolInfo = ''
    try {
      const adapter = getCurrentAdapter()
      const features: ProtocolFeature[] = ['thinking', 'cache_control', 'tool_search', 'streaming', 'image_input', 'parallel_tool_use']
      const supportedFeatures = features.filter(f => adapter.supports(f)).join(', ')
      protocolInfo = `\n  protocol: ${adapter.protocolType}\n  features: ${supportedFeatures}`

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
        `  base_url: ${provider.env.ANTHROPIC_BASE_URL || 'N/A'}${protocolInfo}`,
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
    const currentBaseUrl = process.env.ANTHROPIC_BASE_URL || 'default'
    const lines: string[] = ['Available providers:']

    // 获取当前适配器协议信息
    let currentProtocol = 'unknown'
    try {
      currentProtocol = getCurrentAdapter().protocolType
    } catch {}

    for (const [name, config] of Object.entries(providers)) {
      const isActive =
        currentBaseUrl === (config.env.ANTHROPIC_BASE_URL || '')
      const marker = isActive ? chalk.green(' (active)') : ''
      const desc = config.description ? ` — ${config.description}` : ''
      const typeInfo = config.type ? `, type: ${config.type}` : ''
      lines.push(
        `  ${chalk.bold(name)}${marker}${desc}\n` +
          `    model: ${config.model || 'N/A'}\n` +
          `    base_url: ${config.env.ANTHROPIC_BASE_URL || 'N/A'}${typeInfo}`,
      )
    }

    // 显示当前协议信息
    try {
      const adapter = getCurrentAdapter()
      const features: ProtocolFeature[] = ['thinking', 'cache_control', 'tool_search', 'streaming', 'image_input', 'parallel_tool_use']
      const supportedFeatures = features.filter(f => adapter.supports(f)).join(', ')
      lines.push('')
      lines.push(`Current protocol: ${currentProtocol}`)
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

  // 如果指定了 --type，覆写 provider 的 type 字段
  if (typeOverride) {
    provider.type = typeOverride as ProviderConfig['type']
  }

  return (
    <ProviderSwitch
      onDone={onDone}
      providerName={providerArg}
      provider={provider}
      sessionOnly={sessionOnly}
    />
  )
}
