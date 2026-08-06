// MiniClaude/src/services/api/protocol/anthropic-adapter.ts
import type { ProtocolAdapter, ProtocolFeature } from './adapter';
import type { AdapterRequest, UnifiedResponse, UnifiedStreamEvent } from './types';
import type { BetaRawMessageStreamEvent } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs';
import type { Stream } from '@anthropic-ai/sdk/streaming.mjs';

export class AnthropicAdapter implements ProtocolAdapter {
    readonly protocolType = 'anthropic' as const;
    readonly providerName = 'Anthropic';

    supports(feature: ProtocolFeature, _model?: string): boolean {
        return true;
    }

    /**
     * 将 UnifiedMessage[] 转换为 Anthropic API 格式的消息数组
     */
    private toAnthropicMessages(request: AdapterRequest): Array<Record<string, unknown>> {
        return request.messages.map(msg => ({
            role: msg.role,
            content: msg.content.map(block => {
                if (block.type === 'text') return { type: 'text', text: block.text };
                if (block.type === 'tool_use')
                    return { type: 'tool_use', id: block.id, name: block.name, input: block.input };
                if (block.type === 'tool_result')
                    return {
                        type: 'tool_result',
                        tool_use_id: block.toolUseId,
                        content: block.content,
                        is_error: block.isError,
                    };
                if (block.type === 'thinking')
                    return { type: 'thinking', thinking: block.thinking, signature: block.signature };
                return block;
            }),
        }));
    }

    /**
     * 将 AdapterRequest 构造为 Anthropic API 参数
     */
    private toAnthropicParams(request: AdapterRequest): Record<string, unknown> {
        return {
            model: request.model,
            messages: this.toAnthropicMessages(request),
            ...(request.system.length > 0 && { system: request.system }),
            ...(request.tools.length > 0 && { tools: request.tools }),
            max_tokens: request.maxTokens,
            ...(request.temperature !== undefined && { temperature: request.temperature }),
            ...(request.thinking && {
                thinking:
                    request.thinking.type === 'adaptive'
                        ? { type: 'adaptive' }
                        : { type: 'enabled', budget_tokens: request.thinking.budgetTokens ?? 0 },
            }),
            ...(request.toolChoice && { tool_choice: request.toolChoice }),
        };
    }

    /**
     * 将 Anthropic SDK 的 BetaRawMessageStreamEvent 映射为 UnifiedStreamEvent
     *
     * @param toolUseIds content_block index → tool_use id 映射。
     *   Anthropic 的 content_block_delta 事件只带 index 不带 block id，
     *   需要借助 content_block_start 阶段记录的 index→id 关联，
     *   才能让 tool_use_delta 关联到正确的 tool call。
     */
    fromAnthropicEvent(
        event: BetaRawMessageStreamEvent,
        toolUseIds: Map<number, string> = new Map()
    ): UnifiedStreamEvent | UnifiedStreamEvent[] {
        switch (event.type) {
            case 'message_start':
                return { type: 'message_start', id: event.message.id, model: event.message.model };
            case 'content_block_start':
                if (event.content_block.type === 'text') {
                    return { type: 'text', delta: event.content_block.text };
                } else if (event.content_block.type === 'tool_use') {
                    // 记录 index → id，供后续 content_block_delta 关联
                    toolUseIds.set(event.index, event.content_block.id);
                    return {
                        type: 'tool_use_start',
                        id: event.content_block.id,
                        name: event.content_block.name,
                        input: event.content_block.input as Record<string, unknown>,
                    };
                } else if (event.content_block.type === 'thinking') {
                    return {
                        type: 'thinking',
                        delta: event.content_block.thinking,
                        signature: event.content_block.signature,
                    };
                }
                return [];
            case 'content_block_delta':
                if (event.delta.type === 'text_delta') {
                    return { type: 'text', delta: event.delta.text };
                } else if (event.delta.type === 'input_json_delta') {
                    // 统一 delta 语义为 { arguments }（增量 JSON 字符串），
                    // 与 OpenAICompatibleAdapter 的 tool_use_delta 格式保持一致
                    const id = toolUseIds.get(event.index) ?? 'pending';
                    return { type: 'tool_use_delta', id, delta: { arguments: event.delta.partial_json } };
                } else if (event.delta.type === 'thinking_delta') {
                    return { type: 'thinking', delta: event.delta.thinking };
                }
                return [];
            case 'content_block_stop':
                return [];
            case 'message_delta':
                return {
                    type: 'message_delta',
                    stopReason: event.delta.stop_reason || null,
                    usage: event.usage
                        ? {
                              inputTokens: event.usage.input_tokens,
                              outputTokens: event.usage.output_tokens,
                          }
                        : undefined,
                };
            case 'message_stop':
                return [];
            default:
                return [];
        }
    }

    async *sendStream(request: AdapterRequest): AsyncIterable<UnifiedStreamEvent> {
        // 获取 Anthropic SDK 客户端
        const { getAnthropicClient } = await import('../client.js');
        const anthropic = await getAnthropicClient({
            maxRetries: 0,
            model: request.model,
        });

        const params = { ...this.toAnthropicParams(request), stream: true };

        const stream = (await anthropic.beta.messages.create(params as any, {
            signal: request.signal,
        })) as unknown as Stream<BetaRawMessageStreamEvent>;

        // 流式解析期间维护 content_block index → tool_use id 映射
        const toolUseIds = new Map<number, string>();
        for await (const part of stream) {
            const events = this.fromAnthropicEvent(part, toolUseIds);
            const eventList = Array.isArray(events) ? events : [events];
            for (const event of eventList) {
                yield event;
            }
        }
    }

    async sendNonStreaming(request: AdapterRequest): Promise<UnifiedResponse> {
        const { getAnthropicClient } = await import('../client.js');
        const anthropic = await getAnthropicClient({
            maxRetries: 0,
            model: request.model,
        });

        const params = { ...this.toAnthropicParams(request), stream: false };

        const response = await anthropic.beta.messages.create(params as any);

        return {
            id: response.id,
            model: response.model,
            stopReason: response.stop_reason || null,
            usage: {
                inputTokens: response.usage?.input_tokens || 0,
                outputTokens: response.usage?.output_tokens || 0,
            },
            message: {
                role: 'assistant',
                content: response.content.map(block => {
                    if (block.type === 'text') return { type: 'text', text: block.text };
                    if (block.type === 'tool_use')
                        return {
                            type: 'tool_use',
                            id: block.id,
                            name: block.name,
                            input: block.input as Record<string, unknown>,
                        };
                    if (block.type === 'thinking')
                        return { type: 'thinking', thinking: block.thinking, signature: block.signature };
                    return { type: 'text', text: '' };
                }),
            },
        };
    }

    getDefaultModel(tier: 'sonnet' | 'haiku' | 'opus'): string {
        // 当前 canonical 名（src/utils/model/configs.ts firstParty 字段）
        switch (tier) {
            case 'sonnet':
                return 'claude-sonnet-4-6';
            case 'haiku':
                return 'claude-haiku-4-5';
            case 'opus':
                return 'claude-opus-4-6';
        }
    }

    getDefaultCapabilities(_model?: string): { contextWindow: number; maxOutputTokens: number } {
        return { contextWindow: 200000, maxOutputTokens: 8192 };
    }
}
