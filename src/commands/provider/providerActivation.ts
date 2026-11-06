// MiniClaude/src/commands/provider/providerActivation.ts
// Provider 激活服务（方案步骤 1，自 provider.tsx 抽取）
//
// 职责：
//  - 写 activeProvider 持久化（问题 #1）
//  - global/session env 注入 + prevInjectedKeys 先删后注入（问题 #4/#10，含切回 first-party 的 baseURL 残留）
//  - host 管理路由：filterManagedEnv 过滤受管变量（问题 #9）
//  - 维护进程内 sessionProvider + sessionEnvKeys，供 adapter 路由与 UI 激活态判断（问题 #3）
//  - 写 providers 时读 existingProviders 走 uncached/clone 路径（避免把 per-source 缓存污染对象 spread 落盘，问题 #2 方案面约束）
//  - env 缺失防护：provider.env || {}（问题 #21）
//
// 失败安全：不抛未捕获异常，统一返回 { error }。

import {
  updateSettingsForSource,
  getSettingsFilePathForSource,
  parseSettingsFile,
} from '../../utils/settings/settings.js'
import { applyConfigEnvironmentVariables } from '../../utils/managedEnv.js'
import { isEnvTruthy } from '../../utils/envUtils.js'
import { isProviderManagedEnvVar } from '../../utils/managedEnvConstants.js'
import type { ProviderConfig } from '../../utils/settings/types.js'
import type { SettingsJson } from '../../utils/settings/types.js'
import type { ResolvableProviderType } from './resolve.js'
import {
  resetActiveProviderTierModelsForTestingOnly,
  setActiveProviderTierModels,
} from '../../utils/model/providerTierModels.js'

// ---------------------------------------------------------------------------
// 进程内会话状态
// ---------------------------------------------------------------------------

let sessionProvider: string | null = null
let sessionEnvKeys: string[] = []
let lastInjectedGlobalKeys: string[] = []
// --type 覆盖产生的 CLAUDE_CODE_API_PROVIDER 残留跟踪（#30）：
// 当次切换后保留（--type 生效），下次激活时先清理再按需重注入。
let lastTypeOverrideKey: string | null = null

export function getSessionProvider(): string | null {
  return sessionProvider
}

export function getSessionEnvKeys(): string[] {
  return sessionEnvKeys
}

/** 仅供测试：重置模块级会话状态 */
export function resetActivationStateForTestingOnly(): void {
  sessionProvider = null
  sessionEnvKeys = []
  lastInjectedGlobalKeys = []
  lastTypeOverrideKey = null
  resetActiveProviderTierModelsForTestingOnly()
}

// ---------------------------------------------------------------------------
// 内部工具
// ---------------------------------------------------------------------------

/**
 * 读取磁盘上 userSettings 的原始 providers（uncached/clone 路径）。
 * getSettingsForSource 命中缓存时直接返回缓存对象（settings.ts:313），
 * 直接 spread 会把 per-source 缓存污染（如 --type mutation）落盘 —— 这里必须走磁盘克隆。
 */
function readExistingProvidersUncached(): Record<string, ProviderConfig> | null {
  const filePath = getSettingsFilePathForSource('userSettings')
  if (!filePath) return null
  const { settings } = parseSettingsFile(filePath)
  return (settings?.providers as Record<string, ProviderConfig> | undefined) || null
}

/** host 管理模式下过滤受管变量；非 host 模式原样返回 */
function filterManagedEnv(env: Record<string, string>): Record<string, string> {
  if (!isEnvTruthy(process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST)) return env
  const filtered: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (!isProviderManagedEnvVar(key)) {
      filtered[key] = value
    }
  }
  return filtered
}

/**
 * 先删上次注入的 key（session env + 上次 global 注入），再补缺注入目标 env。
 * 补缺语义：不覆盖用户已显式设置的环境变量（顶层 env 为唯一真相源）。
 */
function injectEnvWithCleanup(
  env: Record<string, string>,
  recordAsSession: boolean,
): void {
  // 清理：session env keys 总是清理（global 切换清除 session env —— 审核补充 7）；
  // lastInjectedGlobalKeys 在 global 路径再清理（避免误删用户手工 export 的变量）。
  const toRemove = new Set<string>(sessionEnvKeys)
  if (!recordAsSession) {
    for (const key of lastInjectedGlobalKeys) toRemove.add(key)
    lastInjectedGlobalKeys = []
  }
  for (const key of toRemove) {
    delete process.env[key]
  }
  sessionEnvKeys = []

  const injected: string[] = []
  for (const [key, value] of Object.entries(env)) {
    if (process.env[key] === undefined) {
      process.env[key] = value
      injected.push(key)
    }
  }

  if (recordAsSession) {
    sessionEnvKeys = injected
  } else {
    lastInjectedGlobalKeys = injected
  }
}

// ---------------------------------------------------------------------------
// 激活服务
// ---------------------------------------------------------------------------

export interface ActivateProviderResult {
  error: string | null
}

export function activateProvider(
  providerName: string,
  provider: ProviderConfig | undefined,
  options: { sessionOnly?: boolean; typeOverride?: ResolvableProviderType } = {},
): ActivateProviderResult {
  const { sessionOnly, typeOverride } = options

  // #30：统一管理 --type 的 CLAUDE_CODE_API_PROVIDER 会话态。
  // 每次激活先清上次 --type 残留，再按本次 typeOverride 设置/清除。
  // （provider.tsx 不再直接操作该 env —— 收敛到激活服务，避免跨切换污染路由）
  if (lastTypeOverrideKey) {
    delete process.env[lastTypeOverrideKey]
    lastTypeOverrideKey = null
  }
  if (typeOverride) {
    if (typeOverride === 'auto' || typeOverride === 'firstParty') {
      // auto/firstParty：回落 providers.type / auto-detect 解析，不设 env 覆盖
      delete process.env.CLAUDE_CODE_API_PROVIDER
    } else {
      process.env.CLAUDE_CODE_API_PROVIDER = typeOverride
      lastTypeOverrideKey = 'CLAUDE_CODE_API_PROVIDER'
    }
  }

  // providers[name] 不存在时返回明确错误（问题 #9 遗留 1）
  if (!provider) {
    const existing = readExistingProvidersUncached()
    if (!existing || !existing[providerName]) {
      return {
        error: `Provider "${providerName}" not found in settings.`,
      }
    }
    provider = existing[providerName]
  }

  const isHostManaged = isEnvTruthy(process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST)
  const rawEnv = provider.env || {} // 问题 #21：env 缺失防护
  const filteredEnv = filterManagedEnv(rawEnv)

  // -------------------------------------------------------------------------
  // session-only：注入 process.env，不落盘
  // -------------------------------------------------------------------------
  if (sessionOnly) {
    injectEnvWithCleanup(filteredEnv, true)
    sessionProvider = providerName
    // 档位映射（defaultModels）随激活态一起切：会话级切换不写 settings，
    // 只能靠进程内状态让 getDefault{Sonnet,Haiku,Opus}Model() 读到。
    setActiveProviderTierModels(provider.defaultModels)
    return { error: null }
  }

  // -------------------------------------------------------------------------
  // host 管理路由：仅合并非受管 env，不写 activeProvider
  // -------------------------------------------------------------------------
  if (isHostManaged) {
    const existingProviders = readExistingProvidersUncached() || {}
    const mergedProvider = {
      ...(existingProviders[providerName] || {}),
      ...provider,
      env: {
        ...(existingProviders[providerName]?.env || {}),
        ...filteredEnv,
      },
    }
    const providersUpdate = {
      ...existingProviders,
      [providerName]: mergedProvider,
    }
    const result = updateSettingsForSource('userSettings', {
      providers: providersUpdate,
    } as Partial<SettingsJson>)
    if (result.error) {
      return { error: `Failed to persist provider env: ${result.error.message}` }
    }

    injectEnvWithCleanup(filteredEnv, false)
    setActiveProviderTierModels(provider.defaultModels)
    return { error: null }
  }

  // -------------------------------------------------------------------------
  // 正常路由：写 activeProvider + 嵌套 providers[name] + env 注入
  // -------------------------------------------------------------------------
  const existingProviders = readExistingProvidersUncached() || {}

  // 构造新 provider 对象（浅拷贝 + env 合并补缺，不覆盖用户已显式设置的 key），
  // 不触碰 per-source 缓存对象；type 保留用户配置（#29：不再 delete）
  const mergedProvider: ProviderConfig = {
    ...(existingProviders[providerName] || {}),
    ...provider,
    env: {
      ...(existingProviders[providerName]?.env || {}),
      ...filteredEnv,
    },
  }

  const providersUpdate = {
    ...existingProviders,
    [providerName]: mergedProvider,
  }

  const settingsUpdate: Partial<SettingsJson> & {
    activeProvider: string
    providers: Record<string, ProviderConfig>
  } = {
    activeProvider: providerName, // 关键修复（#1）：当前基线无任何写入方
    providers: providersUpdate,
  }

  // updateSettingsForSource 内部会自动创建目录（settings.ts:434）
  const result = updateSettingsForSource('userSettings', settingsUpdate as Partial<SettingsJson>)
  if (result.error) {
    return { error: `Failed to persist provider: ${result.error.message}` }
  }

  // 先删上次注入的 key（含旧 baseURL），再补缺注入目标 env（#10/#19）
  injectEnvWithCleanup(filteredEnv, false)
  setActiveProviderTierModels(provider.defaultModels)
  sessionProvider = null

  // 热刷新 proxy/mTLS 缓存重建
  applyConfigEnvironmentVariables()

  return { error: null }
}

/** 获取当前会话中生效的 providerName（session > activeProvider > null） */
export function getActiveProviderName(): string | null {
  if (sessionProvider) return sessionProvider
  const filePath = getSettingsFilePathForSource('userSettings')
  if (!filePath) return null
  const { settings } = parseSettingsFile(filePath)
  return (settings?.activeProvider as string | undefined) || null
}