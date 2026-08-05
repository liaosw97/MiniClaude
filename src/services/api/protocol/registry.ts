// MiniClaude/src/services/api/protocol/registry.ts
import type { ProtocolAdapter } from './adapter';
import type { ProtocolType } from './adapter';
import { AdapterNotFoundError } from './errors';
import { AnthropicAdapter } from './anthropic-adapter';
import { OpenAICompatibleAdapter } from './openai-adapter';
import { getInitialSettings } from '../../../utils/settings/settings.js';
import { isProviderManagedEnvVar } from '../../../utils/managedEnvConstants.js';
import { resolveProtocolType } from '../../../commands/provider/resolve.js';
import type { ResolvedProtocolType } from '../../../commands/provider/resolve.js';
import type { ResolvableProviderType } from '../../../commands/provider/resolve.js';
import { getSessionProvider } from '../../../commands/provider/providerActivation.js';

/** 共享 AnthropicAdapter 的注册键（anthropic / firstParty / auto 共用；client 每请求按 env 构建，共享安全） */
const DEFAULT_ADAPTER_KEY = '__default_anthropic__';

/**
 * 协议适配器注册表。
 *
 * 问题 #5 修复：键由 protocolType 改为 **providerName**——
 * 同协议多 provider（如 DeepSeek + Qwen）各注册独立适配器，切换互不覆盖。
 * anthropic/firstParty/auto 共享 DEFAULT_ADAPTER_KEY 上的 AnthropicAdapter。
 *
 * 兼容旧调用：getAdapter(typeOrName) 先按名取，再按 protocolType 线性查找（同协议首个）。
 */
export class AdapterRegistry {
    private adapters = new Map<string, ProtocolAdapter>();
    private initialized = false;

    register(adapter: ProtocolAdapter, providerName?: string): void {
        this.adapters.set(providerName ?? DEFAULT_ADAPTER_KEY, adapter);
    }

    /** 按 providerName 或 ProtocolType 取适配器；均未命中返回共享 anthropic，仍无则抛错 */
    getAdapter(providerName: string): ProtocolAdapter {
        const direct = this.adapters.get(providerName);
        if (direct) return direct;
        // 兼容旧调用点：按协议类型查找（同协议第一个注册的）
        const byType = [...this.adapters.values()].find(
            a => a.protocolType === (providerName as ProtocolType),
        );
        if (byType) return byType;
        const fallback = this.adapters.get(DEFAULT_ADAPTER_KEY);
        if (fallback) return fallback;
        throw new AdapterNotFoundError(providerName as ProtocolType);
    }

    getAdapterForType(type: ProtocolType): ProtocolAdapter | undefined {
        return [...this.adapters.values()].find(a => a.protocolType === type);
    }

    /** #13：仅清空适配器（initAdapters 重建用），不清 initialized */
    clear(): void {
        this.adapters.clear();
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

    getInitializedAdapter(providerName?: string): ProtocolAdapter {
        if (!this.initialized) {
            // 惰性初始化兜底：避免任何遗漏的启动路径（如 fast-path、-p 等）
            // 在 init() 之前触达 getCurrentAdapter() 时崩溃。
            // initAdapters() 先 clear 再重建，重复调用安全（#13）。
            initAdapters();
        }

        const effectiveName = providerName ?? resolveActiveProviderName();

        // #5：provider 级键控——同协议多 provider 各注册独立适配器，按名直达
        if (effectiveName) {
            const direct = this.adapters.get(effectiveName);
            if (direct) return direct;
        }

        // 无 provider 级适配器（anthropic/firstParty/auto 共享路径）→ 协议解析单一来源
        const resolvedType = resolveCurrentType(effectiveName);
        const byType = this.getAdapterForType(resolvedType as ProtocolType);
        if (byType) return byType;

        // #11/#12：非 anthropic 协议无注册适配器时明确警告，不静默 fallback
        if (resolvedType !== 'anthropic') {
            console.warn(
                `[registry] No adapter registered for protocol "${resolvedType}" ` +
                    `(provider: ${effectiveName ?? 'default'}); falling back to anthropic. ` +
                    `Configure the provider with type "openai-compatible", or implement a gemini/bedrock adapter.`,
            );
        }

        const fallback = this.adapters.get(DEFAULT_ADAPTER_KEY);
        if (!fallback) throw new AdapterNotFoundError('anthropic');
        return fallback;
    }
}

export const adapterRegistry = new AdapterRegistry();

/** 解析当前生效的 providerName（session > activeProvider；均无则 null） */
function resolveActiveProviderName(): string | null {
    const sessionProviderName = getSessionProvider();
    if (sessionProviderName) return sessionProviderName;
    try {
        const settings = getInitialSettings();
        return (settings?.activeProvider as string | undefined) || null;
    } catch {
        return null;
    }
}

/** 取当前生效 provider 的 type（或 undefined），交 resolveProtocolType 统一判定 */
function resolveCurrentType(providerName: string | null): ResolvedProtocolType {
    let providerType: ResolvableProviderType | undefined;
    if (providerName) {
        try {
            const settings = getInitialSettings();
            const providers = settings?.providers as
                | Record<string, { type?: string }>
                | undefined;
            providerType = providers?.[providerName]?.type as
                | ResolvableProviderType
                | undefined;
        } catch {
            providerType = undefined;
        }
    }
    return resolveProtocolType(providerType, process.env.ANTHROPIC_BASE_URL);
}

export function initAdapters(): void {
    // #13：先 clear 再重建——provider 从 settings 删除后旧适配器不残留
    adapterRegistry.clear();

    // 始终注册共享 AnthropicAdapter（anthropic/firstParty/auto 共用；
    // getAnthropicClient() 每请求按 process.env 构建，共享实例安全）
    adapterRegistry.register(new AnthropicAdapter(), DEFAULT_ADAPTER_KEY);

    // 根据 providers 配置注册 OpenAICompatibleAdapter（每 provider 独立实例，问题 #5）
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
            for (const [providerName, config] of Object.entries(providers)) {
                if (config.type === 'openai-compatible') {
                    const baseURL = config.env?.ANTHROPIC_BASE_URL;
                    // #20：apiKey 同时接受 ANTHROPIC_AUTH_TOKEN（旧）与 ANTHROPIC_API_KEY（SDK 惯例）
                    const apiKey =
                        config.env?.ANTHROPIC_AUTH_TOKEN || config.env?.ANTHROPIC_API_KEY;
                    if (!baseURL || !apiKey) {
                        console.warn(
                            `[initAdapters] Provider "${providerName}" (openai-compatible) ` +
                                `missing ANTHROPIC_BASE_URL or api key (ANTHROPIC_AUTH_TOKEN/ANTHROPIC_API_KEY); skipped.`,
                        );
                        continue;
                    }
                    try {
                        const adapter = new OpenAICompatibleAdapter({
                            baseURL,
                            apiKey,
                            modelMapping:
                                (config.adapterConfig?.modelMapping as Record<string, string>) ||
                                undefined,
                            defaultModels: config.defaultModels as
                                | { sonnet?: string; haiku?: string; opus?: string }
                                | undefined,
                            defaultModel:
                                (config.adapterConfig?.defaultModel as string) || undefined,
                            // #4：旧版 vLLM / 部分网关 400 拒绝 stream_options 时可关 usage 上报
                            includeUsage:
                                (config.adapterConfig?.includeUsage as boolean) ?? undefined,
                            // #5：provider 级上下文窗口 / 最大输出（默认 128K / 4096）
                            contextWindow:
                                (config.adapterConfig?.contextWindow as number) ?? undefined,
                            maxOutputTokens:
                                (config.adapterConfig?.maxOutputTokens as number) ?? undefined,
                        });
                        adapterRegistry.register(adapter, providerName);
                    } catch (err) {
                        console.warn(
                            `[initAdapters] Failed to register OpenAI-compatible adapter for "${providerName}":`,
                            err,
                        );
                    }
                } else if (config.type === 'gemini' || config.type === 'bedrock') {
                    // #11：声明但无适配器的 type 明确警告，不静默 fallback
                    console.warn(
                        `[initAdapters] Provider "${providerName}" declares type "${config.type}" ` +
                            `but no adapter is implemented; requests will fall back to anthropic.`,
                    );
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

/**
 * 获取当前生效适配器。
 *
 * 可选 providerName 兼容 38 处既有调用点（不传时按 session > activeProvider 解析）；
 * 传 providerName 时直达该 provider 的独立适配器（问题 #5）。
 */
export function getCurrentAdapter(providerName?: string): ProtocolAdapter {
    return adapterRegistry.getInitializedAdapter(providerName);
}