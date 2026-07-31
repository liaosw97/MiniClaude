import { describe, it, expect } from 'vitest'
import type { ProtocolType, ProtocolFeature, ProtocolAdapter } from 'src/services/api/protocol/adapter'

describe('ProtocolAdapter', () => {
  it('should have valid ProtocolType values', () => {
    const types: ProtocolType[] = ['anthropic', 'openai-compatible', 'gemini', 'bedrock']
    expect(types).toHaveLength(4)
  })

  it('should define ProtocolFeature as union type', () => {
    const feature: ProtocolFeature = 'thinking'
    expect(['thinking', 'cache_control', 'tool_search', 'beta_headers']).toContain(feature)
  })

  it('should validate ProtocolAdapter interface structure', () => {
    // 编译时验证接口结构，运行时验证 mock 实现
    const adapter: ProtocolAdapter = {
      protocolType: 'anthropic' as const,
      providerName: 'Test',
      supports: (_feature: ProtocolFeature, _model?: string) => true,
      sendStream: async function* (_request: any) {},
      sendNonStreaming: async (_request: any) => ({}) as any,
      getDefaultModel: (_tier: 'sonnet' | 'haiku' | 'opus') => 'test',
      getDefaultCapabilities: () => ({ contextWindow: 100, maxOutputTokens: 100 }),
    }
    expect(adapter.protocolType).toBe('anthropic')
    expect(adapter.supports('thinking')).toBe(true)
    expect(adapter.getDefaultCapabilities().contextWindow).toBe(100)
  })
})