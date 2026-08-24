import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { getInitialSettings } from 'src/utils/settings/settings';
import { adapterRegistry, initAdapters, getCurrentAdapter } from 'src/services/api/protocol/registry';
import type { OpenAICompatibleAdapter } from 'src/services/api/protocol/openai-adapter';

vi.mock('src/utils/settings/settings', () => ({
    getInitialSettings: vi.fn(),
}));

describe('A1-A4 registry 接线（per-model 配置 + 告警）', () => {
    const mockGetInitialSettings = vi.mocked(getInitialSettings);

    let warnSpy: ReturnType<typeof vi.spyOn>;

    beforeEach(() => {
        adapterRegistry.reset();
        vi.restoreAllMocks();
        mockGetInitialSettings.mockReset();
        warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    });

    afterEach(() => {
        warnSpy.mockRestore();
    });

    it('models.<id> 收窄为纯 wire 字段并随适配器构造（registry 用例 8 部分）', () => {
        mockGetInitialSettings.mockReturnValue({
            providers: {
                deepseek: {
                    type: 'openai-compatible',
                    env: {
                        ANTHROPIC_BASE_URL: 'https://api.deepseek.com/v1',
                        ANTHROPIC_AUTH_TOKEN: 'sk-deepseek',
                    },
                    adapterConfig: { thinkingMode: 'reasoning_effort' },
                    models: {
                        'deepseek-v4-flash': {
                            contextWindow: 1000000,
                            maxOutputTokens: 384000,
                            reasoningEffortMap: { low: 'high', medium: 'high', high: 'high', max: 'max' },
                            defaultReasoningEffort: 'high',
                            assistantReasoningPassthrough: true,
                            maxTokensParam: 'max_completion_tokens',
                        },
                        'bad-model': {
                            contextWindow: 'not-a-number',
                            reasoningEffortMap: { low: 42 },
                            maxTokensParam: 'wrong-value',
                        },
                    },
                },
            },
        } as never);

        initAdapters();
        const adapter = getCurrentAdapter('deepseek') as unknown as OpenAICompatibleAdapter;

        // per-model wire 字段已收窄并生效（buildRequestBody 按 request.model）
        const body = (adapter as unknown as {
            buildRequestBody(r: unknown, s: boolean): Record<string, unknown>;
        }).buildRequestBody(
            {
                model: 'deepseek-v4-flash',
                messages: [],
                system: [],
                tools: [],
                maxTokens: 2048,
                stream: true,
                thinking: { type: 'enabled', budgetTokens: 1024 },
            } as never,
            true,
        );
        expect(body.reasoning_effort).toBe('high') // defaultReasoningEffort 直接下发
        expect(body.max_completion_tokens).toBe(2048) // maxTokensParam 覆盖 provider 级
        expect(body.max_tokens).toBeUndefined()

        // 非法值回默认：bad-model 的 contextWindow/maxTokensParam 未收窄（fallback provider 级）
        const body2 = (adapter as unknown as {
            buildRequestBody(r: unknown, s: boolean): Record<string, unknown>;
        }).buildRequestBody(
            {
                model: 'bad-model',
                messages: [],
                system: [],
                tools: [],
                maxTokens: 2048,
                stream: true,
                thinking: { type: 'enabled', budgetTokens: 1024 },
            } as never,
            true,
        );
        expect(body2.max_tokens).toBe(2048) // 非法 maxTokensParam → 默认 'max_tokens'
        expect(body2.max_completion_tokens).toBeUndefined()
    });

    it('models.<id> 误写 thinkingMode/imageInput（能力声明字段）→ 丢弃并 console.warn', () => {
        mockGetInitialSettings.mockReturnValue({
            providers: {
                deepseek: {
                    type: 'openai-compatible',
                    env: {
                        ANTHROPIC_BASE_URL: 'https://api.deepseek.com/v1',
                        ANTHROPIC_AUTH_TOKEN: 'sk-deepseek',
                    },
                    adapterConfig: { thinkingMode: 'reasoning_effort' },
                    models: {
                        'deepseek-chat': {
                            thinkingMode: 'auto',
                            imageInput: true,
                        },
                    },
                },
            },
        } as never);

        initAdapters();
        const adapter = getCurrentAdapter('deepseek') as unknown as OpenAICompatibleAdapter;

        // 模型级 thinkingMode 被丢弃 → 不改变 provider 级配置（仍 reasoning_effort）
        expect(adapter.supports('thinking')).toBe(true)
        expect(adapter.supports('image_input')).toBe(false)
        // 告警产生（thinkingMode + imageInput 各一次）
        const warns = warnSpy.mock.calls.map(c => String(c[0]));
        expect(warns.some(w => w.includes('"thinkingMode" is not supported at model level'))).toBe(true)
        expect(warns.some(w => w.includes('"imageInput" is not supported at model level'))).toBe(true)
    });

    it('override 对 thinking 配 true 而 thinkingMode 未配置 → console.warn（true 方向被忽略）', () => {
        mockGetInitialSettings.mockReturnValue({
            providers: {
                deepseek: {
                    type: 'openai-compatible',
                    env: {
                        ANTHROPIC_BASE_URL: 'https://api.deepseek.com/v1',
                        ANTHROPIC_AUTH_TOKEN: 'sk-deepseek',
                    },
                    adapterConfig: {
                        modelCapabilityOverrides: {
                            '*': { thinking: true, adaptive_thinking: true, image_input: true },
                        },
                    },
                },
            },
        } as never);

        initAdapters();
        const adapter = getCurrentAdapter('deepseek') as unknown as OpenAICompatibleAdapter;

        // true 方向被忽略：不配 thinkingMode → supports 仍 false（声明与 wire 一致）
        expect(adapter.supports('thinking')).toBe(false)
        expect(adapter.supports('adaptive_thinking')).toBe(false)
        expect(adapter.supports('image_input')).toBe(false)
        // 三条告警（thinking / adaptive_thinking / image_input）
        const warns = warnSpy.mock.calls.map(c => String(c[0]));
        expect(warns.some(w => w.includes('.thinking=true is ignored'))).toBe(true)
        expect(warns.some(w => w.includes('.adaptive_thinking=true is ignored'))).toBe(true)
        expect(warns.some(w => w.includes('.image_input=true is ignored'))).toBe(true)
    });

    it('provider 级 A1-A4 新字段接线：thinkingMode 生效、imageInput 生效', () => {
        mockGetInitialSettings.mockReturnValue({
            providers: {
                qwen: {
                    type: 'openai-compatible',
                    env: {
                        ANTHROPIC_BASE_URL: 'https://dashscope.aliyuncs.com/compatible-mode/v1',
                        ANTHROPIC_AUTH_TOKEN: 'sk-qwen',
                    },
                    adapterConfig: {
                        thinkingMode: 'reasoning_effort',
                        imageInput: true,
                        toolResultImages: true,
                        reasoningContentFields: ['reasoning', 'reasoning_content'],
                        usageCacheFields: { read: ['custom_read'] },
                        structuredOutputMode: 'json_schema',
                        assistantReasoningPassthrough: true,
                    },
                },
            },
        } as never);

        initAdapters();
        const adapter = getCurrentAdapter('qwen') as unknown as OpenAICompatibleAdapter;
        expect(adapter.supports('thinking')).toBe(true)
        expect(adapter.supports('image_input')).toBe(true)
        // toolResultImages 收窄后可用（改造①配置接线）
        expect((adapter as any).config.toolResultImages).toBe(true)
    });
});
