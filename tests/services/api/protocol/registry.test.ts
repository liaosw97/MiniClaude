import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import {
    AdapterRegistry,
    getCurrentAdapter,
    initAdapters,
    adapterRegistry,
    resolveActiveProviderEnv,
} from 'src/services/api/protocol/registry';
import { AdapterNotFoundError } from 'src/services/api/protocol/errors';
import { getInitialSettings } from 'src/utils/settings/settings';
import type { ProtocolAdapter, ProtocolFeature } from 'src/services/api/protocol/adapter';
import type { AdapterRequest, UnifiedResponse, UnifiedStreamEvent } from 'src/services/api/protocol/types';

vi.mock('src/utils/settings/settings', () => ({
    getInitialSettings: vi.fn(),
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
    getDefaultModel(_tier: 'sonnet' | 'haiku' | 'opus'): string {
        return 'mock';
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

    it('should no-op when settings unavailable (失败安全)', () => {
        mockGetInitialSettings.mockReturnValue(undefined as never);
        expect(() => resolveActiveProviderEnv()).not.toThrow();
        expect(process.env.ANTHROPIC_BASE_URL).toBeUndefined();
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
