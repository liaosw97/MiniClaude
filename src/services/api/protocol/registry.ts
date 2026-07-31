// MiniClaude/src/services/api/protocol/registry.ts
import type { ProtocolAdapter } from './adapter';
import type { ProtocolType } from './adapter';
import { AdapterNotInitializedError, AdapterNotFoundError } from './errors';
import { AnthropicAdapter } from './anthropic-adapter';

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
            throw new AdapterNotInitializedError();
        }
        // Provider-aware routing: 读取 provider 配置或环境变量确定使用哪个适配器
        let resolvedType: ProtocolType = 'anthropic';

        // 1. 读取 settings.json 的 providers 配置
        try {
            // 动态导入避免循环依赖
            const { getInitialSettings } = require('../../utils/settings/settings.js');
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
        const { getInitialSettings } = require('../../utils/settings/settings.js');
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

export function getCurrentAdapter(): ProtocolAdapter {
    return adapterRegistry.getInitializedAdapter();
}
