// MiniClaude/src/services/api/protocol/registry.ts
import type { ProtocolAdapter } from './adapter';
import type { ProtocolType } from './adapter';
import type { ProtocolFeature } from './adapter';
import { AdapterNotFoundError } from './errors';
import { AnthropicAdapter } from './anthropic-adapter';
import { OpenAICompatibleAdapter, type OpenAIAdapterConfig } from './openai-adapter';
import type { AdapterPricing, PricingLengthTier, PricingSource, PricingTier } from './types';
import { isValidTimezone, parseHhMm } from './pricing-tiers';
import { getInitialSettings } from '../../../utils/settings/settings.js';
import { resolveProtocolWithSource } from '../../../commands/provider/resolve.js';
import type { ResolvableProviderType } from '../../../commands/provider/resolve.js';
import type { ProtocolResolution } from '../../../commands/provider/resolve.js';
import { getSessionProvider, injectProviderEnvAtStartup } from '../../../commands/provider/providerActivation.js';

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

    /**
     * 按 providerName 或 ProtocolType 取适配器；均未命中返回共享 anthropic，仍无则抛错。
     *
     * #10 同类加固：**只对协议类型字面量**（'anthropic' / 'openai-compatible' / …）
     * 开放「同协议第一个」回退。具名 provider 未注册时不得借用同协议其它 provider 的
     * 适配器——那会把请求发到别家的 baseURL / apiKey（#10 在 getInitializedAdapter 的
     * 同款写法）。此方法目前只有测试在用，但保留无限制回退容易被误用，故收窄。
     */
    getAdapter(providerName: string): ProtocolAdapter {
        const direct = this.adapters.get(providerName);
        if (direct) return direct;
        const PROTOCOL_TYPES: readonly string[] = [
            'anthropic',
            'openai-compatible',
            'gemini',
            'bedrock',
        ];
        if (PROTOCOL_TYPES.includes(providerName)) {
            // 兼容旧调用点：按协议类型查找（同协议第一个注册的）
            const byType = this.getAdapterForType(providerName as ProtocolType);
            if (byType) return byType;
        }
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
        const resolution = resolveCurrentResolution(effectiveName);
        // 协议是「猜」的或具名 provider 漏写 type 时告警（#8 / #8.1）。
        warnIfProtocolGuessed(effectiveName, resolution);
        const resolvedType = resolution.protocol;
        // 仅「无具名 provider」（纯 env 配置）时才按协议类型挑选适配器。
        // 具名 provider 没注册自己的适配器时绝不能借用其它 provider 的适配器：
        // 同协议多 provider 各自持有 baseURL / apiKey，借用会把请求发到别家端点，
        // 也可能把别家密钥当成自己的用。此类情况走下方告警 + anthropic 回退。
        if (!effectiveName) {
            const byType = this.getAdapterForType(resolvedType as ProtocolType);
            if (byType) return byType;
        }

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
export function resolveActiveProviderName(): string | null {
    const sessionProviderName = getSessionProvider();
    if (sessionProviderName) return sessionProviderName;
    try {
        const settings = getInitialSettings();
        return (settings?.activeProvider as string | undefined) || null;
    } catch {
        return null;
    }
}

/** 已告警过的「host 推断」组合（provider|baseUrl），避免每次请求刷屏 */
const warnedHostInference = new Set<string>();
/** 已告警过的「具名 provider 漏写 type」组合（#8.1） */
const warnedMissingProviderType = new Set<string>();

/**
 * 当前生效 provider 的协议判定 + 来源。
 *
 * `source === 'host'` 表示协议是「猜」的（既没声明 type，也没设
 * CLAUDE_CODE_API_PROVIDER，仅凭 ANTHROPIC_BASE_URL 的 host 推断）。
 * 此时 Anthropic Messages 格式的第三方网关（LiteLLM / anthropic-compatible 代理）
 * 会被误翻成 Chat Completions 并 404 —— 调用方需据此给出可操作建议。
 */
export function getCurrentProtocolResolution(providerName?: string): ProtocolResolution {
    const effectiveName = providerName ?? resolveActiveProviderName();
    const resolution = resolveCurrentResolution(effectiveName);
    warnIfProtocolGuessed(effectiveName, resolution);
    return resolution;
}

function resolveCurrentResolution(providerName: string | null): ProtocolResolution {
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
    // 具名 provider 关闭 host 启发式（#8.1）：缺失 type 时按原生 anthropic 处理，
    // 由迁移（materializeProviderTypes）把历史推断结果固化为显式 type。
    // 纯 env 配置（providerName === null）保留 host 启发式。
    return resolveProtocolWithSource(providerType, process.env.ANTHROPIC_BASE_URL, {
        allowHostInference: !providerName,
    });
}

/**
 * 协议判定不明确时打一条可操作告警（每 provider+baseUrl 一次）：
 * - `source === 'host'`：纯 env 配置下协议是猜的（#8 衍生）；
 * - `source === 'default'` 且为具名 provider：漏写 type，已按原生 anthropic 处理（#8.1）。
 */
function warnIfProtocolGuessed(
    providerName: string | null,
    resolution: ProtocolResolution,
): void {
    const baseUrl = process.env.ANTHROPIC_BASE_URL ?? '';
    if (resolution.source === 'host') {
        const key = `${providerName ?? 'default'}|${baseUrl}`;
        if (warnedHostInference.has(key)) return;
        warnedHostInference.add(key);
        console.warn(
            `[registry] provider "${providerName ?? 'default'}" 未声明 type，仅凭 ANTHROPIC_BASE_URL 的 host ` +
                `推断为 "openai-compatible"（${baseUrl}）。若该端点是 Anthropic Messages 格式` +
                `（LiteLLM / anthropic-compatible 代理等），请求会被错误翻译并 404 —— 请配置 ` +
                `providers.${providerName ?? '<name>'}.type = "anthropic"（firstParty 为兼容写法），或设 CLAUDE_CODE_API_PROVIDER=anthropic。`,
        );
        return;
    }

    // #8.1：具名 provider 漏写 type（也无 env 覆盖）→ 已按原生 anthropic 处理。
    // 提示显式声明，避免「其实是 OpenAI 端点」时反复 400。
    if (resolution.source === 'default' && providerName) {
        const key = `missing-type|${providerName}|${baseUrl}`;
        if (warnedMissingProviderType.has(key)) return;
        warnedMissingProviderType.add(key);
        console.warn(
            `[registry] provider "${providerName}" 未声明 type，已按 "anthropic"（原生 Messages 格式）处理，` +
                `不再按 base_url host 推断。若该端点是 OpenAI 兼容（Chat Completions）端点，` +
                `请配置 providers.${providerName}.type = "openai-compatible"；` +
                `若确为 Anthropic Messages 格式，请显式声明 providers.${providerName}.type = "anthropic"（firstParty 为兼容写法）。`,
        );
    }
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
                      models?: Record<string, Record<string, unknown>>;
                  }
              >
            | undefined;
        if (providers) {
            for (const [providerName, config] of Object.entries(providers)) {
                // #8.2：按「解析后的协议」注册，而不是只看 type === 'openai-compatible'。
                // 否则 `type: "auto"` + CLAUDE_CODE_API_PROVIDER=openai-compatible 会解析为
                // openai-compatible 却没有注册适配器 → 回退 anthropic 并按错格式发送。
                // 具名 provider 关闭 host 推断，与 getInitializedAdapter 同口径。
                const resolvedProtocol = resolveProtocolWithSource(
                    config.type as ResolvableProviderType | undefined,
                    config.env?.ANTHROPIC_BASE_URL,
                    { allowHostInference: false },
                ).protocol;
                if (resolvedProtocol === 'openai-compatible') {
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
                        const adapterConfig = config.adapterConfig;
                        // A1-A4：9 个新 adapterConfig 字段（宽松 Record → 按 OpenAIAdapterConfig 收窄，非法值回默认）
                        // 能力声明字段（thinkingMode/imageInput）不做类型校验外的过滤；
                        // override true 告警在 validateCapabilityOverrides 完成。
                        validateCapabilityOverrides(adapterConfig, providerName);
                        // #22 遗留：adapterConfig.defaultModel 从未生效（唯一消费方 adapter.getDefaultModel
                        // 已删除，档位模型改由 providers.<name>.defaultModels 在 model.ts 解析）。
                        // 旧配置不报错，但给一次可操作告警，避免用户以为它还在起作用。
                        if (typeof adapterConfig?.defaultModel === 'string' && adapterConfig.defaultModel) {
                            console.warn(
                                `[initAdapters] Provider "${providerName}" 的 adapterConfig.defaultModel 已废弃且从未生效；` +
                                    `请改用 providers.${providerName}.defaultModels {sonnet,haiku,opus}，` +
                                    `或 env.ANTHROPIC_DEFAULT_{SONNET,HAIKU,OPUS}_MODEL。`,
                            );
                        }
                        const adapter = new OpenAICompatibleAdapter({
                            baseURL,
                            apiKey,
                            modelMapping:
                                (adapterConfig?.modelMapping as Record<string, string>) ||
                                undefined,
                            // #4：旧版 vLLM / 部分网关 400 拒绝 stream_options 时可关 usage 上报
                            includeUsage:
                                (adapterConfig?.includeUsage as boolean) ?? undefined,
                            // #5：provider 级上下文窗口 / 最大输出（默认 128K / 4096）
                            // 带范围校验：防止 1M 上下文与 >131072 输出上限被静默透传
                            contextWindow: narrowContextWindow(
                                adapterConfig?.contextWindow,
                                providerName,
                            ),
                            maxOutputTokens: narrowMaxOutputTokens(
                                adapterConfig?.maxOutputTokens,
                                providerName,
                            ),
                            // --- A1-A4 新字段（默认关，未配置一律 undefined → 适配器回默认） ---
                            thinkingMode: narrowThinkingMode(adapterConfig?.thinkingMode),
                            reasoningContentFields:
                                narrowStringArray(adapterConfig?.reasoningContentFields),
                            reasoningEffortMap: narrowEffortMap(
                                adapterConfig?.reasoningEffortMap,
                            ),
                            defaultReasoningEffort:
                                typeof adapterConfig?.defaultReasoningEffort === 'string'
                                    ? adapterConfig.defaultReasoningEffort
                                    : undefined,
                            maxTokensParam: narrowMaxTokensParam(
                                adapterConfig?.maxTokensParam,
                            ),
                            imageInput:
                                typeof adapterConfig?.imageInput === 'boolean'
                                    ? adapterConfig.imageInput
                                    : undefined,
                            toolResultImages:
                                typeof adapterConfig?.toolResultImages === 'boolean'
                                    ? adapterConfig.toolResultImages
                                    : undefined,
                            structuredOutputMode: narrowStructuredOutputMode(
                                adapterConfig?.structuredOutputMode,
                            ),
                            usageCacheFields: narrowUsageCacheFields(
                                adapterConfig?.usageCacheFields,
                            ),
                            assistantReasoningPassthrough:
                                typeof adapterConfig?.assistantReasoningPassthrough === 'boolean'
                                    ? adapterConfig.assistantReasoningPassthrough
                                    : undefined,
                            // A6：provider 价格表（每百万 token；非法值丢弃并告警）
                            pricing: narrowPricing(
                                adapterConfig?.pricing,
                                providerName,
                                `providers.${providerName}.adapterConfig.pricing`,
                            ),
                            // P4：价目来源开关（非法值告警并回默认「快照优先」）
                            pricingSource: narrowPricingSource(
                                adapterConfig?.pricingSource,
                                providerName,
                            ),
                            // per-model wire 配置（providers.<name>.models 收窄；仅限纯 wire 字段）
                            modelConfigs: narrowModelConfigs(config.models, providerName),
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

// ---------------------------------------------------------------------------
// A1-A4 配置收窄 helpers（宽松 Record<string, unknown> → OpenAIAdapterConfig 字段）
// ---------------------------------------------------------------------------

/** A1：thinkingMode 收窄（'none' | 'reasoning_effort' | 'auto'，非法值回默认 none） */
function narrowThinkingMode(v: unknown): OpenAIAdapterConfig['thinkingMode'] {
    return v === 'reasoning_effort' || v === 'auto' ? v : v === 'none' ? 'none' : undefined
}

/**
 * P4：价目来源开关收窄。写错时**告警**而不是静默接受：
 * 一个拼错的 'config'（如 'configure'）会让人以为改了来源，实际仍是快照优先。
 */
function narrowPricingSource(v: unknown, providerName: string): PricingSource | undefined {
    if (v === undefined) return undefined
    if (v === 'snapshot' || v === 'config') return v
    console.warn(
        `[initAdapters] Provider "${providerName}": adapterConfig.pricingSource must be "snapshot" or "config"; ignored (default "snapshot").`,
    )
    return undefined
}

/** A1：字符串数组收窄（全 string 才接受） */
function narrowStringArray(v: unknown): string[] | undefined {
    return Array.isArray(v) && v.every(x => typeof x === 'string')
        ? (v as string[])
        : undefined
}

/** A1：reasoningEffortMap 收窄（string 或 null 值） */
function narrowEffortMap(v: unknown): Record<string, string | null> | undefined {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
    const out: Record<string, string | null> = {}
    for (const [k, val] of Object.entries(v as Record<string, unknown>)) {
        if (typeof val === 'string') out[k] = val
        else if (val === null) out[k] = null
    }
    return Object.keys(out).length > 0 ? out : undefined
}

/** A1：maxTokensParam 收窄 */
function narrowMaxTokensParam(v: unknown): OpenAIAdapterConfig['maxTokensParam'] {
    return v === 'max_tokens' || v === 'max_completion_tokens' ? v : undefined
}

/** A3：structuredOutputMode 收窄 */
function narrowStructuredOutputMode(v: unknown): OpenAIAdapterConfig['structuredOutputMode'] {
    return v === 'json_schema' || v === 'none' ? v : undefined
}

/**
 * 上下文窗口 / 最大输出 token 收窄（配置入口的**健全性**校验）。
 *
 * 背景（2026-09-04 会话日志）：`adapterConfig.contextWindow = 1000000` 被原样
 * 透传，使 autocompact 算出 effectiveWindow=980000，本地压缩永不触发（P1-1）。
 *
 * 职责划分：本层只做「是不是一个合理的正整数」，不做供应商策略性上限——
 * 因为上限是 per-provider 的（deepseek 合法 384000，GLM 只有 131072），
 * 策略性夹取在 context.ts（能拿到 detectModelProvider）与
 * openai-adapter.ts（能拿到 per-provider 配置）完成。
 */
const SANITY_MAX_TOKENS = 10_000_000
const MIN_CONTEXT_WINDOW = 1_024

function narrowBoundedPositiveInt(
    raw: unknown,
    {
        min,
        max,
        field,
        providerName,
    }: { min: number; max: number; field: string; providerName: string },
): number | undefined {
    if (raw === undefined) return undefined
    if (typeof raw !== 'number' || !Number.isFinite(raw)) {
        console.warn(
            `[initAdapters] Provider "${providerName}" ${field}=${String(raw)} is not a finite number; ignored.`,
        )
        return undefined
    }
    if (raw < min) {
        console.warn(
            `[initAdapters] Provider "${providerName}" ${field}=${raw} below minimum ${min}; clamped.`,
        )
        return min
    }
    if (raw > max) {
        console.warn(
            `[initAdapters] Provider "${providerName}" ${field}=${raw} exceeds sanity maximum ${max}; clamped.`,
        )
        return max
    }
    return raw
}

/** provider 级 contextWindow 收窄 */
function narrowContextWindow(v: unknown, providerName: string): number | undefined {
    return narrowBoundedPositiveInt(v, {
        min: MIN_CONTEXT_WINDOW,
        max: SANITY_MAX_TOKENS,
        field: 'adapterConfig.contextWindow',
        providerName,
    })
}

/** provider 级 maxOutputTokens 收窄（见上方职责划分：策略性上限不在此层） */
function narrowMaxOutputTokens(v: unknown, providerName: string): number | undefined {
    return narrowBoundedPositiveInt(v, {
        min: 1,
        max: SANITY_MAX_TOKENS,
        field: 'adapterConfig.maxOutputTokens',
        providerName,
    })
}

/** A4：usageCacheFields 收窄（{read?: string[]; creation?: string[]}） */
function narrowUsageCacheFields(v: unknown): OpenAIAdapterConfig['usageCacheFields'] {
    if (!v || typeof v !== 'object' || Array.isArray(v)) return undefined
    const u = v as { read?: unknown; creation?: unknown }
    const out: { read?: string[]; creation?: string[] } = {}
    if (Array.isArray(u.read) && u.read.every(x => typeof x === 'string')) {
        out.read = u.read as string[]
    }
    if (Array.isArray(u.creation) && u.creation.every(x => typeof x === 'string')) {
        out.creation = u.creation as string[]
    }
    return Object.keys(out).length > 0 ? out : undefined
}

/**
 * A6：价格表收窄（每百万 token 计价）。
 *
 * - 必填：inputMissPerMillion、outputPerMillion（缺一即整体丢弃并告警，
 *   避免"配置写错 → 静默按 0 计价"）；
 * - 可选：currency（1-8 字符）、inputHitPerMillion、cacheWritePerMillion；
 * - 未知键/非数字/负数 → 丢弃该键并告警，不阻断其余字段。
 */
/**
 * `pricing.tiers[]` 合法键。未知键只告警不阻断（与 provider 级字段同策略）。
 */
const TIER_KEYS = new Set(['from', 'to', 'multiplier', 'timezone'])

/** `pricing.lengthTiers[]` 合法键 */
const LENGTH_TIER_KEYS = new Set([
    'aboveTokens',
    'inputMissPerMillion',
    'inputHitPerMillion',
    'outputPerMillion',
    'cacheWritePerMillion',
])

/**
 * 读一个非负数值价格字段。`required` 时的告警必须说清“丢了什么”：
 * provider 级必填缺失会整块丢弃 pricing，长度档里缺失只丢该档。
 */
function readPricingRate(
    raw: Record<string, unknown>,
    key: string,
    required: boolean,
    providerName: string,
    scope: string,
    dropTarget: 'pricing' | 'field' = 'pricing',
): number | undefined {
    const value = raw[key]
    if (value === undefined) {
        if (required) {
            console.warn(
                `[initAdapters] Provider "${providerName}": ${scope}.${key} is required; ${dropTarget} ignored.`,
            )
        }
        return undefined
    }
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
        console.warn(
            `[initAdapters] Provider "${providerName}": ${scope}.${key} must be a non-negative number; ` +
                `${required ? `${dropTarget} ignored.` : 'field ignored.'}`,
        )
        return undefined
    }
    return value
}

function narrowPricing(
    v: unknown,
    providerName: string,
    scope: string,
): AdapterPricing | undefined {
    if (v === undefined) return undefined
    if (!v || typeof v !== 'object' || Array.isArray(v)) {
        console.warn(`[initAdapters] Provider "${providerName}": ${scope} must be an object; ignored.`)
        return undefined
    }
    const raw = v as Record<string, unknown>
    const KNOWN = new Set([
        'currency',
        'inputMissPerMillion',
        'inputHitPerMillion',
        'outputPerMillion',
        'cacheWritePerMillion',
        'tiers',
        'timezone',
        'lengthTiers',
    ])
    for (const key of Object.keys(raw)) {
        if (!KNOWN.has(key)) {
            console.warn(
                `[initAdapters] Provider "${providerName}": ${scope}.${key} is not a known pricing field; ignored.`,
            )
        }
    }

    const inputMissPerMillion = readPricingRate(raw, 'inputMissPerMillion', true, providerName, scope)
    const outputPerMillion = readPricingRate(raw, 'outputPerMillion', true, providerName, scope)
    if (inputMissPerMillion === undefined || outputPerMillion === undefined) return undefined

    const inputHitPerMillion = readPricingRate(raw, 'inputHitPerMillion', false, providerName, scope)
    const cacheWritePerMillion = readPricingRate(raw, 'cacheWritePerMillion', false, providerName, scope)

    let currency: string | undefined
    if (raw.currency !== undefined) {
        if (typeof raw.currency === 'string' && raw.currency.trim() !== '' && raw.currency.trim().length <= 8) {
            currency = raw.currency.trim()
        } else {
            console.warn(
                `[initAdapters] Provider "${providerName}": ${scope}.currency must be a non-empty string (<=8 chars); ignored.`,
            )
        }
    }

    // 分时段档位（峰谷）。非法时区/非法窗口只丢那一项（或整个 tiers），
    // 不能静默接下去——否则白天会按半价显示，而这正是要修的问题。
    let timezone: string | undefined
    if (raw.timezone !== undefined) {
        if (typeof raw.timezone === 'string' && isValidTimezone(raw.timezone.trim())) {
            timezone = raw.timezone.trim()
        } else {
            console.warn(
                `[initAdapters] Provider "${providerName}": ${scope}.timezone must be a valid IANA timezone ` +
                    `(e.g. "Asia/Shanghai"); ignored — tiers will use the local timezone.`,
            )
        }
    }

    let tiers: PricingTier[] | undefined
    if (raw.tiers !== undefined) {
        tiers = narrowPricingTiers(raw.tiers, providerName, scope)
        if (tiers !== undefined && tiers.length === 0) tiers = undefined
    }

    // 长度档（`len <= N` 的另一分支，与分时档位正交）。同样是坏项即告警 + 丢弃。
    let lengthTiers: PricingLengthTier[] | undefined
    if (raw.lengthTiers !== undefined) {
        lengthTiers = narrowPricingLengthTiers(raw.lengthTiers, providerName, scope)
        if (lengthTiers !== undefined && lengthTiers.length === 0) lengthTiers = undefined
    }

    return {
        ...(currency ? { currency } : {}),
        inputMissPerMillion,
        ...(inputHitPerMillion !== undefined ? { inputHitPerMillion } : {}),
        outputPerMillion,
        ...(cacheWritePerMillion !== undefined ? { cacheWritePerMillion } : {}),
        ...(tiers ? { tiers } : {}),
        ...(timezone ? { timezone } : {}),
        ...(lengthTiers ? { lengthTiers } : {}),
    }
}

/**
 * `pricing.lengthTiers` 收窄：逐项校验，坏项丢弃并告警（保留好项）。
 * 顺序无关：输出按 `aboveTokens` 升序；重复阈值只保留第一个并告警（覆盖关系不明确，
 * 不能静默按数组顺序取一条）。
 */
function narrowPricingLengthTiers(
    v: unknown,
    providerName: string,
    scope: string,
): PricingLengthTier[] | undefined {
    if (!Array.isArray(v)) {
        console.warn(
            `[initAdapters] Provider "${providerName}": ${scope}.lengthTiers must be an array; ignored.`,
        )
        return undefined
    }
    const out: PricingLengthTier[] = []
    v.forEach((entry, index) => {
        const where = `${scope}.lengthTiers[${index}]`
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            console.warn(`[initAdapters] Provider "${providerName}": ${where} must be an object; ignored.`)
            return
        }
        const raw = entry as Record<string, unknown>
        for (const key of Object.keys(raw)) {
            if (!LENGTH_TIER_KEYS.has(key)) {
                console.warn(
                    `[initAdapters] Provider "${providerName}": ${where}.${key} is not a known length-tier field; ignored.`,
                )
            }
        }
        const above = raw.aboveTokens
        if (typeof above !== 'number' || !Number.isInteger(above) || above < 0) {
            console.warn(
                `[initAdapters] Provider "${providerName}": ${where}.aboveTokens must be a non-negative integer; ignored.`,
            )
            return
        }
        const miss = readPricingRate(raw, 'inputMissPerMillion', true, providerName, where, 'field')
        const completion = readPricingRate(raw, 'outputPerMillion', true, providerName, where, 'field')
        if (miss === undefined || completion === undefined) return
        const hit = readPricingRate(raw, 'inputHitPerMillion', false, providerName, where)
        const write = readPricingRate(raw, 'cacheWritePerMillion', false, providerName, where)
        if (out.some(tier => tier.aboveTokens === above)) {
            console.warn(
                `[initAdapters] Provider "${providerName}": ${where}.aboveTokens=${above} duplicates an earlier tier; ignored.`,
            )
            return
        }
        out.push({
            aboveTokens: above,
            inputMissPerMillion: miss,
            ...(hit !== undefined ? { inputHitPerMillion: hit } : {}),
            outputPerMillion: completion,
            ...(write !== undefined ? { cacheWritePerMillion: write } : {}),
        })
    })
    if (out.length === 0) return undefined
    return out.sort((a, b) => a.aboveTokens - b.aboveTokens)
}

/**
 * `pricing.tiers` 收窄：逐项校验，坏项丢弃并告警（保留好项）。
 * 非数组 → 整块 tiers 丢弃。
 */
function narrowPricingTiers(
    v: unknown,
    providerName: string,
    scope: string,
): PricingTier[] | undefined {
    if (!Array.isArray(v)) {
        console.warn(
            `[initAdapters] Provider "${providerName}": ${scope}.tiers must be an array; ignored.`,
        )
        return undefined
    }
    const out: PricingTier[] = []
    v.forEach((entry, index) => {
        const where = `${scope}.tiers[${index}]`
        if (!entry || typeof entry !== 'object' || Array.isArray(entry)) {
            console.warn(`[initAdapters] Provider "${providerName}": ${where} must be an object; ignored.`)
            return
        }
        const raw = entry as Record<string, unknown>
        for (const key of Object.keys(raw)) {
            if (!TIER_KEYS.has(key)) {
                console.warn(
                    `[initAdapters] Provider "${providerName}": ${where}.${key} is not a known tier field; ignored.`,
                )
            }
        }
        const from = typeof raw.from === 'string' ? raw.from.trim() : undefined
        const to = typeof raw.to === 'string' ? raw.to.trim() : undefined
        const fromMinutes = from !== undefined ? parseHhMm(from) : undefined
        const toMinutes = to !== undefined ? parseHhMm(to) : undefined
        if (fromMinutes === undefined || toMinutes === undefined) {
            console.warn(
                `[initAdapters] Provider "${providerName}": ${where}.from/to must be "HH:MM" (24h); ignored.`,
            )
            return
        }
        if (fromMinutes === toMinutes) {
            console.warn(
                `[initAdapters] Provider "${providerName}": ${where} has from === to (empty window); ignored.`,
            )
            return
        }
        const multiplier = raw.multiplier
        if (typeof multiplier !== 'number' || !Number.isFinite(multiplier) || multiplier <= 0) {
            console.warn(
                `[initAdapters] Provider "${providerName}": ${where}.multiplier must be a positive number; ignored.`,
            )
            return
        }
        let tierTimezone: string | undefined
        if (raw.timezone !== undefined) {
            if (typeof raw.timezone === 'string' && isValidTimezone(raw.timezone.trim())) {
                tierTimezone = raw.timezone.trim()
            } else {
                console.warn(
                    `[initAdapters] Provider "${providerName}": ${where}.timezone must be a valid IANA timezone; ignored.`,
                )
                return
            }
        }
        out.push({
            from: from as string,
            to: to as string,
            multiplier,
            ...(tierTimezone ? { timezone: tierTimezone } : {}),
        })
    })
    return out
}

/**
 * per-model wire 字段白名单（providers.<name>.models 支持；方案 §五评审定稿 v2）。
 * 不含 thinkingMode / imageInput（能力声明字段，仅存在于 provider 级 adapterConfig，
 * 与 supports() 一致；模型级开关收敛于 modelCapabilityOverrides 强制关）。
 */
const MODEL_WIRE_FIELDS = [
    'contextWindow',
    'maxOutputTokens',
    'reasoningEffortMap',
    'defaultReasoningEffort',
    'reasoningContentFields',
    'maxTokensParam',
    'assistantReasoningPassthrough',
    'usageCacheFields',
    'structuredOutputMode',
    'pricing',
] as const

/**
 * providers.<name>.models（宽松 Record<string, Record<string, unknown>>）→
 * OpenAIAdapterConfig 收窄。仅取白名单 wire 字段；误写能力声明字段
 * （thinkingMode/imageInput）→ 丢弃并 console.warn（无效字段容错，方案 §五）。
 */
function narrowModelConfigs(
    models: Record<string, Record<string, unknown>> | undefined,
    providerName: string,
): Record<string, Partial<OpenAIAdapterConfig>> | undefined {
    if (!models) return undefined
    const out: Record<string, Partial<OpenAIAdapterConfig>> = {}
    for (const [modelId, raw] of Object.entries(models)) {
        if (!raw || typeof raw !== 'object') continue
        const cfg: Partial<OpenAIAdapterConfig> = {}
        for (const key of MODEL_WIRE_FIELDS) {
            const v = raw[key]
            if (v === undefined) continue
            switch (key) {
                case 'contextWindow':
                    {
                        const clamped = narrowBoundedPositiveInt(v, {
                            min: MIN_CONTEXT_WINDOW,
                            max: SANITY_MAX_TOKENS,
                            field: `models.${modelId}.contextWindow`,
                            providerName,
                        })
                        if (clamped !== undefined) cfg[key] = clamped
                    }
                    break
                case 'maxOutputTokens':
                    {
                        const clamped = narrowBoundedPositiveInt(v, {
                            min: 1,
                            max: SANITY_MAX_TOKENS,
                            field: `models.${modelId}.maxOutputTokens`,
                            providerName,
                        })
                        if (clamped !== undefined) cfg[key] = clamped
                    }
                    break
                case 'reasoningEffortMap':
                    cfg.reasoningEffortMap = narrowEffortMap(v)
                    break
                case 'defaultReasoningEffort':
                    if (typeof v === 'string') cfg.defaultReasoningEffort = v
                    break
                case 'reasoningContentFields':
                    cfg.reasoningContentFields = narrowStringArray(v)
                    break
                case 'maxTokensParam':
                    cfg.maxTokensParam = narrowMaxTokensParam(v)
                    break
                case 'assistantReasoningPassthrough':
                    if (typeof v === 'boolean') cfg.assistantReasoningPassthrough = v
                    break
                case 'usageCacheFields':
                    cfg.usageCacheFields = narrowUsageCacheFields(v)
                    break
                case 'structuredOutputMode':
                    cfg.structuredOutputMode = narrowStructuredOutputMode(v)
                    break
                case 'pricing':
                    {
                        const pricing = narrowPricing(
                            v,
                            providerName,
                            `models.${modelId}.pricing`,
                        )
                        if (pricing) cfg.pricing = pricing
                    }
                    break
            }
        }
        // 无效字段容错：误写能力声明字段 → 丢弃并告警（不产生错误行为）
        for (const bad of ['thinkingMode', 'imageInput'] as const) {
            if (bad in raw) {
                console.warn(
                    `[initAdapters] Provider "${providerName}" models["${modelId}"] field ` +
                        `"${bad}" is not supported at model level (capability declaration lives ` +
                        `in provider adapterConfig); ignored. To force-disable per model, use ` +
                        `modelCapabilityOverrides: { "${modelId}": { ${bad === 'thinkingMode' ? 'thinking' : 'image_input'}: false } }.`,
                )
            }
        }
        if (Object.keys(cfg).length > 0) out[modelId] = cfg
    }
    return Object.keys(out).length > 0 ? out : undefined
}

/**
 * override 对 thinking/adaptive_thinking/image_input 配 true 而对应开关未配置 → 告警
 * （开启唯一入口为 thinkingMode/imageInput，override true 方向被忽略，见方案 §六.1）。
 */
function validateCapabilityOverrides(
    adapterConfig: Record<string, unknown> | undefined,
    providerName: string,
): void {
    const overrides = adapterConfig?.modelCapabilityOverrides as
        | Record<string, Partial<Record<ProtocolFeature, boolean>>>
        | undefined
    if (!overrides) return
    const thinkingConfigured =
        typeof adapterConfig?.thinkingMode === 'string' &&
        adapterConfig.thinkingMode !== 'none'
    const imageConfigured = adapterConfig?.imageInput === true
    for (const [model, caps] of Object.entries(overrides)) {
        if (caps.thinking === true && !thinkingConfigured) {
            console.warn(
                `[initAdapters] Provider "${providerName}": modelCapabilityOverrides["${model}"]` +
                    `.thinking=true is ignored — thinking is enabled only via adapterConfig.thinkingMode.`,
            )
        }
        if (caps.adaptive_thinking === true && !thinkingConfigured) {
            console.warn(
                `[initAdapters] Provider "${providerName}": modelCapabilityOverrides["${model}"]` +
                    `.adaptive_thinking=true is ignored — thinking is enabled only via adapterConfig.thinkingMode.`,
            )
        }
        if (caps.image_input === true && !imageConfigured) {
            console.warn(
                `[initAdapters] Provider "${providerName}": modelCapabilityOverrides["${model}"]` +
                    `.image_input=true is ignored — image input is enabled only via adapterConfig.imageInput.`,
            )
        }
    }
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

        injectProviderEnvAtStartup(providerEnv);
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