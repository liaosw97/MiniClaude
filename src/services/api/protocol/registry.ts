// MiniClaude/src/services/api/protocol/registry.ts
import type { ProtocolAdapter } from './adapter';
import type { ProtocolType } from './adapter';
import { AdapterNotFoundError } from './errors';
import { AnthropicAdapter } from './anthropic-adapter';
import { getInitialSettings } from '../../../utils/settings/settings.js';
import { isProviderManagedEnvVar } from '../../../utils/managedEnvConstants.js';

export class AdapterRegistry {
    private adapters = new Map<ProtocolType, ProtocolAdapter>();
    private initialized = false;

    register(adapter: ProtocolAdapter): void {
        this.adapters.set(adapter.protocolType, adapter);
    }

    getAdapter(type: ProtocolType): ProtocolAdapter {
        const adapter = this.adapters.get(type);
        if (!adapter) {
            throw new AdapterNotFoundError(type);
        }
        return adapter;
    }

    getInitializedAdapter(): ProtocolAdapter {
        if (!this.initialized) {
            // 惰性初始化兜底：避免任何遗漏的启动路径（如 fast-path、-p 等）
            // 在 init() 之前触达 getCurrentAdapter() 时崩溃。
            // initAdapters() 幂等（同 protocolType 重复注册仅覆盖 Map 条目），重复调用安全。
            initAdapters();
        }
        // Provider-aware routing: 读取 provider 配置或环境变量确定使用哪个适配器
        let resolvedType: ProtocolType = 'anthropic';

        // 1. 读取 settings.json 的 providers 配置
        try {
            const settings = getInitialSettings();
            const providers = settings?.providers as Record<string, { type?: string }> | undefined;
            const activeProviderName = settings?.activeProvider as string | undefined;
            if (providers && activeProviderName) {
                const activeProvider = providers[activeProviderName];
                if (activeProvider?.type && activeProvider.type !== 'auto') {
                    resolvedType = activeProvider.type as ProtocolType;
                }
            }
        } catch {
            // settings 不可用时忽略
        }

        // 2. 环境变量 fallback
        if (resolvedType === 'anthropic') {
            const envProvider = process.env['CLAUDE_CODE_API_PROVIDER'];
            if (envProvider === 'openai-compatible') {
                resolvedType = 'openai-compatible';
            } else if (envProvider === 'gemini') {
                resolvedType = 'gemini';
            } else if (envProvider === 'bedrock') {
                resolvedType = 'bedrock';
            }
        }

        // 3. ANTHROPIC_BASE_URL 自动检测 fallback
        if (resolvedType === 'anthropic') {
            const baseUrl = process.env.ANTHROPIC_BASE_URL;
            if (baseUrl) {
                try {
                    const host = new URL(baseUrl).host;
                    const allowedHosts = ['api.anthropic.com'];
                    if (process.env.USER_TYPE === 'ant') allowedHosts.push('api-staging.anthropic.com');
                    if (!allowedHosts.includes(host)) {
                        resolvedType = 'openai-compatible';
                    }
                } catch {
                    // invalid URL — stay anthropic
                }
            }
        }

        try {
            return this.getAdapter(resolvedType);
        } catch {
            // 如果指定的适配器未注册（如 openai-compatible 未配置），fallback 到 anthropic
            return this.getAdapter('anthropic');
        }
    }

    isInitialized(): boolean {
        return this.initialized;
    }

    markInitialized(): void {
        this.initialized = true;
    }

    reset(): void {
        this.adapters.clear();
        this.initialized = false;
    }
}

export const adapterRegistry = new AdapterRegistry();

export function initAdapters(): void {
    // 始终注册 AnthropicAdapter
    adapterRegistry.register(new AnthropicAdapter());

    // 根据 providers 配置注册 OpenAICompatibleAdapter
    try {
        const settings = getInitialSettings();
        const providers = settings?.providers as
            | Record<
                  string,
                  {
                      type?: string;
                      env?: Record<string, string>;
                      adapterConfig?: Record<string, unknown>;
                      defaultModels?: Record<string, string>;
                  }
              >
            | undefined;
        if (providers) {
            for (const [, config] of Object.entries(providers)) {
                if (
                    config.type === 'openai-compatible' &&
                    config.env?.ANTHROPIC_BASE_URL &&
                    config.env?.ANTHROPIC_AUTH_TOKEN
                ) {
                    try {
                        // 动态导入避免循环依赖
                        const { OpenAICompatibleAdapter } = require('./openai-adapter.js');
                        const adapter = new OpenAICompatibleAdapter({
                            baseURL: config.env.ANTHROPIC_BASE_URL,
                            apiKey: config.env.ANTHROPIC_AUTH_TOKEN,
                            modelMapping: (config.adapterConfig?.modelMapping as Record<string, string>) || undefined,
                            defaultModels: config.defaultModels as
                                | { sonnet?: string; haiku?: string; opus?: string }
                                | undefined,
                            defaultModel: (config.adapterConfig?.defaultModel as string) || undefined,
                        });
                        adapterRegistry.register(adapter);
                    } catch (err) {
                        console.warn('Failed to register OpenAI-compatible adapter:', err);
                    }
                }
            }
        }
    } catch {
        // settings 不可用时忽略
    }

    adapterRegistry.markInitialized();
}

/**
 * 将当前激活 provider 的 env 合并进 process.env（仅补缺，不覆盖已设置变量）。
 *
 * 时序：init() 启动时在 applySafeConfigEnvironmentVariables()（顶层 env 已入
 * process.env）之后调用一次——顶层 env 已设置的 key 会被跳过，providers env 仅补缺，
 * 与"顶层 env 为唯一真相源"的优先级一致。
 * /provider 热切换路径（provider.tsx:33-59,63）不调用本函数，避免与热切换冲突
 * （其已通过写顶层 env + 显式 initAdapters() 生效）。
 *
 * 受管 gating：当 CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST 设置时，复用
 * isProviderManagedEnvVar 逐 key 过滤——受管 provider 变量不得被 providers env
 * 注入（防止绕过 host 管理路由）；非受管 key 仍正常补缺。
 *
 * 失败安全：settings 不可用时无操作、不抛错。
 */
export function resolveActiveProviderEnv(): void {
    try {
        const settings = getInitialSettings() as
            | {
                  providers?: Record<string, { env?: Record<string, string> }>;
                  activeProvider?: string;
              }
            | undefined;
        const providers = settings?.providers;
        const activeProviderName = settings?.activeProvider;
        if (!settings || !providers || !activeProviderName) return;
        const providerEnv = providers[activeProviderName]?.env;
        if (!providerEnv) return;

        const isHostManaged = !!process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST;
        for (const [key, value] of Object.entries(providerEnv)) {
            // 仅补缺：不覆盖已显式设置的环境变量（顶层 env / shell 显式 set）
            if (process.env[key] !== undefined) continue;
            // 受管 gating：host 管理路由时，受管 provider 变量不得注入
            if (isHostManaged && isProviderManagedEnvVar(key)) continue;
            process.env[key] = value;
        }
    } catch {
        // settings 不可用时忽略（失败安全）
    }
}

export function getCurrentAdapter(): ProtocolAdapter {
    return adapterRegistry.getInitializedAdapter();
}
