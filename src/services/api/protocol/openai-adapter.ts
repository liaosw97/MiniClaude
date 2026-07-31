// MiniClaude/src/services/api/protocol/openai-adapter.ts
import OpenAI from 'openai';
import type { ProtocolAdapter, ProtocolFeature } from './adapter';
import type { AdapterRequest, UnifiedResponse, UnifiedStreamEvent, ContentBlock, Usage } from './types';

export interface OpenAIAdapterConfig {
    baseURL: string;
    apiKey: string;
    modelMapping?: Record<string, string>;
    modelCapabilityOverrides?: Record<string, Partial<Record<ProtocolFeature, boolean>>>;
    defaultModels?: { sonnet?: string; haiku?: string; opus?: string };
    /** 最后兜底默认模型（应对 modelMapping/defaultModels 均未配置的非 DeepSeek 供应商） */
    defaultModel?: string;
}

function blockContentToString(blocks: ContentBlock[]): string {
    return blocks.map(b => (b.type === 'text' ? b.text : '')).join('');
}

interface ToolCallAcc {
    id: string;
    name: string;
    arguments: string;
}

export class OpenAICompatibleAdapter implements ProtocolAdapter {
    readonly protocolType = 'openai-compatible' as const;
    readonly providerName = 'OpenAI Compatible';

    constructor(private config: OpenAIAdapterConfig) {}

    supports(feature: ProtocolFeature, model?: string): boolean {
        // 1. per-model override
        if (model && this.config.modelCapabilityOverrides?.[model]?.[feature] !== undefined) {
            return this.config.modelCapabilityOverrides[model][feature]!;
        }
        // 2. 全局 override
        if (this.config.modelCapabilityOverrides?.['*']?.[feature] !== undefined) {
            return this.config.modelCapabilityOverrides['*'][feature]!;
        }
        // 3. 默认值
        // 注意：image_input 不在默认 true 中 — 统一 ContentBlock 类型尚没有 image block，
        // 即便声明支持，toOpenAIMessages 也会静默丢弃图片。避免能力误报。
        const defaultTrue: ProtocolFeature[] = ['streaming', 'parallel_tool_use', 'structured_output'];
        return defaultTrue.includes(feature);
    }

    private mapModel(model: string): string {
        if (this.config.modelMapping?.[model]) {
            return this.config.modelMapping[model];
        }
        return model;
    }

    private toOpenAIMessages(req: AdapterRequest): OpenAI.Chat.ChatCompletionMessageParam[] {
        const messages: OpenAI.Chat.ChatCompletionMessageParam[] = [];

        // system 消息：Anthropic 是顶层参数，OpenAI 是 messages 中的一条
        if (req.system.length > 0) {
            messages.push({
                role: 'system',
                content: req.system.join('\n'),
            });
        }

        for (const msg of req.messages) {
            switch (msg.role) {
                case 'user': {
                    const content: OpenAI.Chat.ChatCompletionContentPart[] = [];
                    for (const block of msg.content) {
                        if (block.type === 'text') {
                            content.push({ type: 'text', text: block.text });
                        } else if (block.type === 'tool_result') {
                            // tool_result.content 是 ContentBlock[]，直接 JSON.stringify 会产生
                            // 多层转义的嵌套 JSON 字符串，部分 OpenAI-compatible 模型解析不稳定。
                            // 提取为纯文本再传输（符合 OpenAI 工具结果格式）。
                            content.push({ type: 'text', text: blockContentToString(block.content) });
                        }
                    }
                    messages.push({ role: 'user', content });
                    break;
                }
                case 'assistant': {
                    const assistantMsg: OpenAI.Chat.ChatCompletionAssistantMessageParam = {
                        role: 'assistant',
                        content: '',
                    };
                    const toolCalls: OpenAI.Chat.ChatCompletionMessageToolCall[] = [];
                    for (const block of msg.content) {
                        if (block.type === 'text') {
                            assistantMsg.content = (assistantMsg.content || '') + block.text;
                        } else if (block.type === 'tool_use') {
                            toolCalls.push({
                                id: block.id,
                                type: 'function',
                                function: {
                                    name: block.name,
                                    arguments: JSON.stringify(block.input),
                                },
                            });
                        } else if (block.type === 'thinking') {
                            // OpenAI 不支持 thinking，丢弃
                        }
                    }
                    if (toolCalls.length > 0) {
                        assistantMsg.tool_calls = toolCalls;
                    }
                    messages.push(assistantMsg);
                    break;
                }
                case 'system': {
                    messages.push({ role: 'system', content: blockContentToString(msg.content) });
                    break;
                }
            }
        }

        return messages;
    }

    private toOpenAITool(tool: import('./types').UnifiedTool): OpenAI.Chat.ChatCompletionTool {
        return {
            type: 'function',
            function: {
                name: tool.name,
                description: tool.description,
                parameters: tool.inputSchema as Record<string, unknown>,
            },
        };
    }

    private toUnifiedEvents(
        chunk: OpenAI.Chat.Completions.ChatCompletionChunk,
        accumulators: Map<number, ToolCallAcc>
    ): UnifiedStreamEvent[] {
        const events: UnifiedStreamEvent[] = [];
        const delta = chunk.choices?.[0]?.delta;

        if (!delta) return events;

        // message_start
        if (chunk.id && chunk.model && !accumulators.has(-1)) {
            events.push({ type: 'message_start', id: chunk.id, model: chunk.model });
        }

        // text delta
        if (delta.content) {
            events.push({ type: 'text', delta: delta.content });
        }

        // tool_use
        if (delta.tool_calls) {
            for (const tc of delta.tool_calls) {
                const index = tc.index;
                if (!accumulators.has(index)) {
                    accumulators.set(index, {
                        id: tc.id || `call_${index}`,
                        name: tc.function?.name || '',
                        arguments: '',
                    });
                    events.push({
                        type: 'tool_use_start',
                        id: tc.id || `call_${index}`,
                        name: tc.function?.name || '',
                        input: {},
                    });
                }
                const acc = accumulators.get(index)!;
                if (tc.function?.arguments) {
                    acc.arguments += tc.function.arguments;
                }
                if (tc.function?.name) {
                    acc.name = tc.function.name;
                }
                if (tc.id) {
                    acc.id = tc.id;
                }
                events.push({
                    type: 'tool_use_delta',
                    id: acc.id,
                    delta: tc.function?.arguments ? { arguments: tc.function.arguments } : {},
                });
            }
        }

        // message_delta
        const choice = chunk.choices?.[0];
        if (choice?.finish_reason) {
            const stopReason =
                choice.finish_reason === 'stop'
                    ? 'end_turn'
                    : choice.finish_reason === 'tool_calls'
                      ? 'tool_use'
                      : choice.finish_reason === 'length'
                        ? 'max_tokens'
                        : null;
            events.push({ type: 'message_delta', stopReason });
        }

        // tool_use_stop
        if (choice?.finish_reason === 'tool_calls') {
            for (const [, acc] of accumulators) {
                events.push({ type: 'tool_use_stop', id: acc.id });
            }
        }

        return events;
    }

    async *sendStream(request: AdapterRequest): AsyncIterable<UnifiedStreamEvent> {
        const openai = new OpenAI({
            baseURL: this.config.baseURL,
            apiKey: this.config.apiKey,
        });

        const stream = await openai.chat.completions.create(
            {
                model: this.mapModel(request.model),
                messages: this.toOpenAIMessages(request),
                tools: request.tools.length > 0 ? request.tools.map(t => this.toOpenAITool(t)) : undefined,
                stream: true,
                max_tokens: request.maxTokens,
                temperature: request.temperature,
            },
            // 透传 AbortSignal（signal 属于 RequestOptions，不是 body 字段）
            { signal: request.signal }
        );

        const accumulators = new Map<number, ToolCallAcc>();
        // OpenAI 流式只在最后一个 chunk 附带 usage，逐 chunk 暂存，message_delta 时补发
        let lastUsage: Usage | undefined;

        for await (const chunk of stream) {
            const events = this.toUnifiedEvents(chunk, accumulators);
            for (const event of events) {
                if (event.type === 'message_delta' && chunk.usage) {
                    lastUsage = {
                        inputTokens: chunk.usage.prompt_tokens || 0,
                        outputTokens: chunk.usage.completion_tokens || 0,
                    };
                    yield { type: 'message_delta', stopReason: event.stopReason, usage: lastUsage };
                } else {
                    yield event;
                }
            }
        }
    }

    async sendNonStreaming(request: AdapterRequest): Promise<UnifiedResponse> {
        const openai = new OpenAI({
            baseURL: this.config.baseURL,
            apiKey: this.config.apiKey,
        });

        const response = await openai.chat.completions.create(
            {
                model: this.mapModel(request.model),
                messages: this.toOpenAIMessages(request),
                tools: request.tools.length > 0 ? request.tools.map(t => this.toOpenAITool(t)) : undefined,
                stream: false,
                max_tokens: request.maxTokens,
                temperature: request.temperature,
            },
            { signal: request.signal }
        );

        const choice = response.choices[0];
        return {
            id: response.id,
            model: response.model,
            stopReason:
                choice.finish_reason === 'stop'
                    ? 'end_turn'
                    : choice.finish_reason === 'tool_calls'
                      ? 'tool_use'
                      : choice.finish_reason === 'length'
                        ? 'max_tokens'
                        : null,
            usage: {
                inputTokens: response.usage?.prompt_tokens || 0,
                outputTokens: response.usage?.completion_tokens || 0,
            },
            message: {
                role: 'assistant',
                content: choice.message.content ? [{ type: 'text', text: choice.message.content }] : [],
            },
        };
    }

    getDefaultModel(tier: 'sonnet' | 'haiku' | 'opus'): string {
        if (this.config.defaultModels?.[tier]) return this.config.defaultModels[tier]!;
        if (this.config.modelMapping) {
            const claudeName =
                tier === 'sonnet'
                    ? 'claude-sonnet-4-20250514'
                    : tier === 'haiku'
                      ? 'claude-haiku-4-20250514'
                      : 'claude-opus-4-20250514';
            if (this.config.modelMapping[claudeName]) return this.config.modelMapping[claudeName];
        }
        // 供应商硬编码默认值仅作为最后兜底。优先使用 config.defaultModel，
        // 避免非 DeepSeek 供应商（vLLM / Groq / Moonshot 等）拿到错误模型。
        return this.config.defaultModel ?? 'deepseek-chat';
    }

    getDefaultCapabilities(): { contextWindow: number; maxOutputTokens: number } {
        return { contextWindow: 128000, maxOutputTokens: 4096 };
    }
}
