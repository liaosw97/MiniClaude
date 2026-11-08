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
let lastInjectedGlobalValues: Record<string, string> = {}
let sessionInjectedValues: Record<string, string> = {}
// --type 覆盖产生的 CLAUDE_CODE_API_PROVIDER 残留跟踪（#30）：
// 当次切换后保留（--type 生效），下次激活时恢复覆盖前的进程环境值。
let lastTypeOverrideKey: string | null = null
let previousTypeOverrideValue: string | undefined
let previousTypeOverrideWasSet = false
let warnedProviderRoutingEnv = false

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
  lastInjectedGlobalValues = {}
  sessionInjectedValues = {}
  lastTypeOverrideKey = null
  previousTypeOverrideValue = undefined
  previousTypeOverrideWasSet = false
  warnedProviderRoutingEnv = false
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

/** provider.env 不应承载全局协议路由变量；其余 host 管理过滤仍按原规则执行。 */
function filterManagedEnv(env: Record<string, string>): Record<string, string> {
  const filtered: Record<string, string> = {}
  for (const [key, value] of Object.entries(env)) {
    if (key.toUpperCase() === 'CLAUDE_CODE_API_PROVIDER') {
      if (!warnedProviderRoutingEnv) {
        warnedProviderRoutingEnv = true
        console.warn(
          'Provider env 中的 CLAUDE_CODE_API_PROVIDER 已忽略；请使用 providers.<name>.type，或设置顶层 CLAUDE_CODE_API_PROVIDER。',
        )
      }
      continue
    }
    if (isEnvTruthy(process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST) && isProviderManagedEnvVar(key)) {
      continue
    }
    filtered[key] = value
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
  // 清理本进程之前注入的 session/global key。即使当前是 session 切换，也必须先清理
  // 启动或上一次全局激活留下的值，否则补缺语义会让新 provider 继续使用旧 endpoint/token。
  // 仅当 process.env[key] 仍等于本进程注入的值时删除，避免误删用户后来手工修改的变量。
  const toRemove = new Set<string>([
    ...sessionEnvKeys,
    ...lastInjectedGlobalKeys,
  ])
  // 本轮清理后旧记录不再代表当前注入值；无论本次是 session 还是 global 切换都要清空。
  // 若用户已经改写过某个变量，后续切换也不应再把它当作本进程注入值删除。
  lastInjectedGlobalKeys = []
  for (const key of toRemove) {
    const expected = sessionInjectedValues[key] ?? lastInjectedGlobalValues[key]
    if (expected !== undefined && process.env[key] === expected) {
      delete process.env[key]
    }
    delete sessionInjectedValues[key]
    delete lastInjectedGlobalValues[key]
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
    sessionInjectedValues = Object.fromEntries(injected.map(key => [key, process.env[key]!]))
  } else {
    lastInjectedGlobalKeys = injected
    lastInjectedGlobalValues = Object.fromEntries(injected.map(key => [key, process.env[key]!]))
  }
}

/**
 * 启动阶段注入当前 active provider 的 env，并纳入 global 清理追踪。
 * 只记录实际由本进程写入的变量，不会删除用户预先设置的变量。
 */
export function injectProviderEnvAtStartup(env: Record<string, string>): void {
  injectEnvWithCleanup(filterManagedEnv(env), false)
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

  // provider 不存在时先校验，不能因为无效命令而破坏当前协议环境。
  if (!provider) {
    const existing = readExistingProvidersUncached()
    if (!existing || !existing[providerName]) {
      return {
        error: `Provider "${providerName}" not found in settings.`,
      }
    }
    provider = existing[providerName]
  }

  // #30：只恢复此前由 --type 覆盖保存的原始值；不得删除用户预先设置的变量。
  if (lastTypeOverrideKey) {
    if (previousTypeOverrideWasSet) {
      process.env[lastTypeOverrideKey] = previousTypeOverrideValue
    } else {
      delete process.env[lastTypeOverrideKey]
    }
    lastTypeOverrideKey = null
    previousTypeOverrideValue = undefined
    previousTypeOverrideWasSet = false
  }
  if (typeOverride && typeOverride !== 'auto' && typeOverride !== 'firstParty') {
    previousTypeOverrideWasSet = process.env.CLAUDE_CODE_API_PROVIDER !== undefined
    previousTypeOverrideValue = process.env.CLAUDE_CODE_API_PROVIDER
    process.env.CLAUDE_CODE_API_PROVIDER = typeOverride
    lastTypeOverrideKey = 'CLAUDE_CODE_API_PROVIDER'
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