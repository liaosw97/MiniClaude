import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    AdapterRegistry,
    getCurrentAdapter,
    initAdapters,
    adapterRegistry,
    resolveActiveProviderEnv,
    getCurrentProtocolResolution,
} from 'src/services/api/protocol/registry';
import { AdapterNotFoundError } from 'src/services/api/protocol/errors';
import { OpenAICompatibleAdapter } from 'src/services/api/protocol/openai-adapter';
import { getInitialSettings } from 'src/utils/settings/settings';
import { activateProvider } from 'src/commands/provider/providerActivation';
import type { ProtocolAdapter, ProtocolFeature } from 'src/services/api/protocol/adapter';
import type { AdapterRequest, UnifiedResponse, UnifiedStreamEvent } from 'src/services/api/protocol/types';

vi.mock('src/utils/settings/settings', () => ({
    getInitialSettings: vi.fn(),
    getSettingsFilePathForSource: vi.fn().mockReturnValue(null),
    getSettings_DEPRECATED: vi.fn().mockReturnValue({}),
    parseSettingsFile: vi.fn().mockReturnValue({ settings: null }),
    updateSettingsForSource: vi.fn(() => ({ error: null })),
}));

class MockAdapter implements ProtocolAdapter {
    protocolType = 'anthropic' as const;
    providerName = 'Mock';
    supports(_feature: ProtocolFeature, _model?: string): boolean {
        return true;
    }
    async *sendStream(_request: AdapterRequest): AsyncIterable<UnifiedStreamEvent> {}
    async sendNonStreaming(_request: AdapterRequest): Promise<UnifiedResponse> {
        throw new Error('Not implemented yet');
    }
    getDefaultCapabilities() {
        return { contextWindow: 100, maxOutputTokens: 100 };
    }
}

describe('AdapterRegistry', () => {
    let registry: AdapterRegistry;

    beforeEach(() => {
        registry = new AdapterRegistry();
    });

    it('should register and retrieve adapters', () => {
        registry.register(new MockAdapter());
        const adapter = registry.getAdapter('anthropic');
        expect(adapter.protocolType).toBe('anthropic');
    });

    it('should throw AdapterNotFoundError when getting unregistered adapter', () => {
        expect(() => registry.getAdapter('openai-compatible')).toThrow(AdapterNotFoundError);
    });

    it('should return isInitialized after initAdapters', () => {
        registry.register(new MockAdapter());
        expect(registry.isInitialized()).toBe(false);
    });

    it('getAdapter：具名 provider 未注册时不借用同协议其它 provider 的适配器（#10 同类）', () => {
        const openaiA = {
            protocolType: 'openai-compatible',
            providerName: 'A',
            supports: () => true,
            sendStream: async function* () {},
            sendNonStreaming: async () => ({}) as never,
            getDefaultCapabilities: () => ({ contextWindow: 1, maxOutputTokens: 1 }),
        } as never;
        registry.register(openaiA, 'providerA');
        registry.register(new MockAdapter()); // 共享 anthropic 回退

        // 按名直达
        expect(registry.getAdapter('providerA')).toBe(openaiA);
        // 未知具名 provider：回退 anthropic，而不是 providerA 的 openai 适配器
        expect(registry.getAdapter('unknown-provider').protocolType).toBe('anthropic');
        // 协议类型字面量仍保留旧的「同协议第一个」语义
        expect(registry.getAdapter('openai-compatible')).toBe(openaiA);
    });
});

describe('getCurrentAdapter', () => {
    afterEach(() => {
        adapterRegistry.reset();
    });

    it('should lazily initialize when registry not initialized (startup path regression)', () => {
        // 回归测试：启动路径（getTools → isToolSearchEnabledOptimistic → getCurrentAdapter）
        // 在 init() 之前触达 getCurrentAdapter() 时不应抛错，而是自动初始化兜底。
        expect(adapterRegistry.isInitialized()).toBe(false);
        const adapter = getCurrentAdapter();
        expect(adapterRegistry.isInitialized()).toBe(true);
        expect(adapter.protocolType).toBe('anthropic');
    });

    it('should return anthropic adapter after initAdapters', () => {
        initAdapters();
        const adapter = getCurrentAdapter();
        expect(adapter.protocolType).toBe('anthropic');
        expect(adapter.providerName).toBe('Anthropic');
    });

    it('should register OpenAI-compatible adapter per provider name and skip missing env (initAdapters)', () => {
        const mockGetInitialSettings = vi.mocked(getInitialSettings);
        mockGetInitialSettings.mockReturnValue({
            providers: {
                deepseek: {
                    type: 'openai-compatible',
                    env: {
                        ANTHROPIC_BASE_URL: 'https://api.deepseek.com/v1',
                        ANTHROPIC_AUTH_TOKEN: 'sk-deepseek',
                    },
                },
                qwen: {
                    type: 'openai-compatible',
                    env: {
                        ANTHROPIC_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
                        ANTHROPIC_AUTH_TOKEN: 'sk-qwen',
                    },
                },
                // 缺 env → 应跳过注册，不抛错
                broken: {
                    type: 'openai-compatible',
                },
            },
        } as never);
        adapterRegistry.reset();
        expect(adapterRegistry.isInitialized()).toBe(false);

        initAdapters();
        expect(adapterRegistry.isInitialized()).toBe(true);

        // 同协议多 provider 各注册独立适配器（#5）
        const deepseek = adapterRegistry.getAdapter('deepseek');
        const qwen = adapterRegistry.getAdapter('qwen');
        expect(deepseek.protocolType).toBe('openai-compatible');
        expect(qwen.protocolType).toBe('openai-compatible');
        // 不同实例（同协议不再互相覆盖）
        expect(deepseek).not.toBe(qwen);

        // 键控直达 + 惰性初始化兜底（步骤3 回归：新 provider 注册后调用不再抛错）
        const viaGetCurrentAdapter = getCurrentAdapter('deepseek');
        expect(viaGetCurrentAdapter).toBe(deepseek);
    });

    it('provider 无自有适配器时不借用其它 provider 的适配器（#8 衍生）', () => {
        // 场景：gw 是 Anthropic 协议的第三方网关但漏配 type（host 非官方），
        // 另一个 provider 声明了 openai-compatible —— 旧实现会按协议类型
        // 取到「第一个同协议适配器」，即把 gw 的请求发到 deepseek 的 baseURL/密钥。
        const savedBaseUrl = process.env.ANTHROPIC_BASE_URL;
        process.env.ANTHROPIC_BASE_URL = 'https://gw.example.com';
        try {
            vi.mocked(getInitialSettings).mockReturnValue({
                activeProvider: 'gw',
                providers: {
                    gw: {
                        env: {
                            ANTHROPIC_BASE_URL: 'https://gw.example.com',
                            ANTHROPIC_AUTH_TOKEN: 'sk-gw',
                        },
                    },
                    deepseek: {
                        type: 'openai-compatible',
                        env: {
                            ANTHROPIC_BASE_URL: 'https://api.deepseek.com/v1',
                            ANTHROPIC_AUTH_TOKEN: 'sk-ds',
                        },
                    },
                },
            } as never);
            adapterRegistry.reset();
            initAdapters();

            // 回退到 anthropic（并告警），而不是 deepseek 的 OpenAI 适配器
            expect(getCurrentAdapter().protocolType).toBe('anthropic');
        } finally {
            if (savedBaseUrl === undefined) delete process.env.ANTHROPIC_BASE_URL;
            else process.env.ANTHROPIC_BASE_URL = savedBaseUrl;
        }
    });
});

describe('协议判定来源与 host 推断告警（#8 衍生）', () => {
    const savedBaseUrl = process.env.ANTHROPIC_BASE_URL;

    afterEach(() => {
        if (savedBaseUrl === undefined) delete process.env.ANTHROPIC_BASE_URL;
        else process.env.ANTHROPIC_BASE_URL = savedBaseUrl;
        delete process.env.CLAUDE_CODE_API_PROVIDER;
        vi.restoreAllMocks();
    });

    it('显式声明 type → source: type，且不告警', () => {
        process.env.ANTHROPIC_BASE_URL = 'https://gw-declared.example.com';
        vi.mocked(getInitialSettings).mockReturnValue({
            activeProvider: 'gw',
            providers: {
                gw: {
                    type: 'firstParty',
                    env: { ANTHROPIC_BASE_URL: 'https://gw-declared.example.com' },
                },
            },
        } as never);
        adapterRegistry.reset();
        initAdapters();
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        expect(getCurrentProtocolResolution()).toEqual({
            protocol: 'anthropic',
            source: 'type',
        });
        expect(
            warnSpy.mock.calls.filter(c => String(c[0]).includes('未声明 type')),
        ).toHaveLength(0);
    });

    it('具名 provider 未声明 type + 非官方 host → anthropic/default，且只告警一次（#8.1）', () => {
        // 用唯一 baseUrl，避免与其它用例的告警去重键冲突
        process.env.ANTHROPIC_BASE_URL = 'https://gw-inferred-warn.example.com';
        vi.mocked(getInitialSettings).mockReturnValue({
            activeProvider: 'gw',
            providers: {
                gw: {
                    env: {
                        ANTHROPIC_BASE_URL: 'https://gw-inferred-warn.example.com',
                        ANTHROPIC_AUTH_TOKEN: 'sk-gw',
                    },
                },
            },
        } as never);
        adapterRegistry.reset();
        initAdapters();
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});

        // #8.1：具名 provider 不再按 host 猜测 → 原生 anthropic
        expect(getCurrentProtocolResolution()).toEqual({
            protocol: 'anthropic',
            source: 'default',
        });
        // 重复判定不重复告警（getCurrentAdapter 有 50+ 调用点）
        getCurrentProtocolResolution();
        getCurrentProtocolResolution();

        const hits = warnSpy.mock.calls.filter(c =>
            String(c[0]).includes('未声明 type'),
        );
        expect(hits).toHaveLength(1);
        expect(String(hits[0][0])).toContain('openai-compatible');
    });

    it('纯 env（无 providers 条目）+ 非官方 host → 仍按 host 推断（source: host）', () => {
        process.env.ANTHROPIC_BASE_URL = 'https://pure-env-inferred.example.com';
        vi.mocked(getInitialSettings).mockReturnValue({} as never);
        adapterRegistry.reset();
        initAdapters();
        vi.spyOn(console, 'warn').mockImplementation(() => {});

        expect(getCurrentProtocolResolution()).toEqual({
            protocol: 'openai-compatible',
            source: 'host',
        });
    });

    it('显式 type: "anthropic" + 非官方 host → 仍为 anthropic，不告警（别名）', () => {
        process.env.ANTHROPIC_BASE_URL = 'https://gw-anthropic-alias.example.com';
        vi.mocked(getInitialSettings).mockReturnValue({
            activeProvider: 'gw',
            providers: {
                gw: {
                    type: 'anthropic',
                    env: {
                        ANTHROPIC_BASE_URL: 'https://gw-anthropic-alias.example.com',
                        ANTHROPIC_AUTH_TOKEN: 'sk-gw',
                    },
                },
            },
        } as never);
        adapterRegistry.reset();
        const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
        initAdapters();

        expect(getCurrentProtocolResolution()).toEqual({
            protocol: 'anthropic',
            source: 'type',
        });
        expect(getCurrentAdapter().protocolType).toBe('anthropic');
        expect(
            warnSpy.mock.calls.filter(c => String(c[0]).includes('未声明 type')),
        ).toHaveLength(0);
    });

    it('type: "auto" + CLAUDE_CODE_API_PROVIDER=openai-compatible → 注册并命中 OpenAI 适配器（#8.2）', () => {
        process.env.CLAUDE_CODE_API_PROVIDER = 'openai-compatible';
        process.env.ANTHROPIC_BASE_URL = 'https://auto-gw.example.com';
        vi.mocked(getInitialSettings).mockReturnValue({
            activeProvider: 'autoGw',
            providers: {
                autoGw: {
                    type: 'auto',
                    env: {
                        ANTHROPIC_BASE_URL: 'https://auto-gw.example.com',
                        ANTHROPIC_AUTH_TOKEN: 'sk-auto',
                    },
                },
            },
        } as never);
        adapterRegistry.reset();
        vi.spyOn(console, 'warn').mockImplementation(() => {});
        initAdapters();

        // auto 保留后仍能按 env 覆盖解析为 openai-compatible，且适配器已按名注册
        expect(getCurrentProtocolResolution()).toEqual({
            protocol: 'openai-compatible',
            source: 'env',
        });
        expect(getCurrentAdapter().protocolType).toBe('openai-compatible');
    });
});

describe('resolveActiveProviderEnv', () => {
    const mockGetInitialSettings = vi.mocked(getInitialSettings);
    const ENV_KEYS = [
        'ANTHROPIC_BASE_URL',
        'ANTHROPIC_AUTH_TOKEN',
        'MC_TEST_CUSTOM_VAR',
        'CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST',
    ];

    let savedEnv: Record<string, string | undefined>;

    beforeEach(() => {
        savedEnv = Object.fromEntries(ENV_KEYS.map(k => [k, process.env[k]]));
        for (const k of ENV_KEYS) {
            delete process.env[k];
        }
        mockGetInitialSettings.mockReturnValue(undefined as never);
    });

    afterEach(() => {
        for (const k of ENV_KEYS) {
            if (savedEnv[k] === undefined) {
                delete process.env[k];
            } else {
                process.env[k] = savedEnv[k];
            }
        }
        vi.resetAllMocks();
    });

    it('should register OpenAI-compatible adapter from adapterConfig.apiKey (#20)', () => {
        adapterRegistry.reset();
        const mockGetInitialSettings = vi.mocked(getInitialSettings);
        mockGetInitialSettings.mockReturnValue({
            providers: {
                'api-key-provider': {
                    type: 'openai-compatible',
                    env: {
                        ANTHROPIC_BASE_URL: 'https://api.example.com',
                        ANTHROPIC_API_KEY: 'sk-from-api-key',
                    },
                },
            },
        } as never);
        initAdapters();
        expect(
            (adapterRegistry.getAdapter('api-key-provider') as OpenAICompatibleAdapter)
                .providerName,
        ).toBe('OpenAI Compatible');
    });

    it('should merge active provider env into process.env when missing (补缺)', () => {
        mockGetInitialSettings.mockReturnValue({
            activeProvider: 'my-provider',
            providers: {
                'my-provider': {
                    env: {
                        ANTHROPIC_BASE_URL: 'https://custom.example.com',
                        ANTHROPIC_AUTH_TOKEN: 'sk-test',
                    },
                },
            },
        } as never);
        resolveActiveProviderEnv();
        expect(process.env.ANTHROPIC_BASE_URL).toBe('https://custom.example.com');
        expect(process.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-test');
    });

    it('should not override already-set env vars (顶层 env / 显式 set 优先)', () => {
        process.env.ANTHROPIC_BASE_URL = 'https://existing.example.com';
        mockGetInitialSettings.mockReturnValue({
            activeProvider: 'my-provider',
            providers: {
                'my-provider': {
                    env: {
                        ANTHROPIC_BASE_URL: 'https://provider.example.com',
                        ANTHROPIC_AUTH_TOKEN: 'sk-provider',
                    },
                },
            },
        } as never);
        resolveActiveProviderEnv();
        expect(process.env.ANTHROPIC_BASE_URL).toBe('https://existing.example.com');
        expect(process.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-provider');
    });

    it('启动注入的 env 纳入 provider 切换清理追踪', () => {
        mockGetInitialSettings.mockReturnValue({
            activeProvider: 'my-provider',
            providers: {
                'my-provider': { env: { ANTHROPIC_BASE_URL: 'https://startup.example.com', ANTHROPIC_AUTH_TOKEN: 'sk-startup' } },
            },
        } as never);
        resolveActiveProviderEnv();
        expect(process.env.ANTHROPIC_BASE_URL).toBe('https://startup.example.com');
        activateProvider('next', { env: { ANTHROPIC_BASE_URL: 'https://next.example.com', ANTHROPIC_AUTH_TOKEN: 'sk-next' } }, {});
        expect(process.env.ANTHROPIC_BASE_URL).toBe('https://next.example.com');
        expect(process.env.ANTHROPIC_AUTH_TOKEN).toBe('sk-next');
    });

    it('should no-op when settings unavailable (失败安全)', () => {
        mockGetInitialSettings.mockReturnValue({} as never);
        resolveActiveProviderEnv();
        expect(process.env.ANTHROPIC_BASE_URL).toBeUndefined();
        expect(process.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    });

    it('should no-op when no activeProvider / providers', () => {
        mockGetInitialSettings.mockReturnValue({} as never);
        resolveActiveProviderEnv();
        expect(process.env.ANTHROPIC_BASE_URL).toBeUndefined();
        expect(process.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
    });

    it('should not inject host-managed provider vars when CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST set (受管 gating)', () => {
        process.env.CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST = '1';
        mockGetInitialSettings.mockReturnValue({
            activeProvider: 'my-provider',
            providers: {
                'my-provider': {
                    env: {
                        ANTHROPIC_BASE_URL: 'https://provider.example.com',
                        ANTHROPIC_AUTH_TOKEN: 'sk-provider',
                        MC_TEST_CUSTOM_VAR: 'custom',
                    },
                },
            },
        } as never);
        resolveActiveProviderEnv();
        expect(process.env.ANTHROPIC_BASE_URL).toBeUndefined();
        expect(process.env.ANTHROPIC_AUTH_TOKEN).toBeUndefined();
        // 非受管 key 仍正常补缺
        expect(process.env.MC_TEST_CUSTOM_VAR).toBe('custom');
    });
});
