import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { AdapterRegistry, getCurrentAdapter, initAdapters, adapterRegistry } from 'src/services/api/protocol/registry'
import { AdapterNotInitializedError, AdapterNotFoundError } from 'src/services/api/protocol/errors'
import type { ProtocolAdapter, ProtocolFeature } from 'src/services/api/protocol/adapter'
import type { AdapterRequest, UnifiedResponse, UnifiedStreamEvent } from 'src/services/api/protocol/types'

class MockAdapter implements ProtocolAdapter {
  protocolType = 'anthropic' as const
  providerName = 'Mock'
  supports(_feature: ProtocolFeature, _model?: string): boolean { return true }
  async *sendStream(_request: AdapterRequest): AsyncIterable<UnifiedStreamEvent> {}
  async sendNonStreaming(_request: AdapterRequest): Promise<UnifiedResponse> { throw new Error('Not implemented yet') }
  getDefaultModel(_tier: 'sonnet' | 'haiku' | 'opus'): string { return 'mock' }
  getDefaultCapabilities() { return { contextWindow: 100, maxOutputTokens: 100 } }
}

describe('AdapterRegistry', () => {
  let registry: AdapterRegistry

  beforeEach(() => {
    registry = new AdapterRegistry()
  })

  it('should register and retrieve adapters', () => {
    registry.register(new MockAdapter())
    const adapter = registry.getAdapter('anthropic')
    expect(adapter.protocolType).toBe('anthropic')
  })

  it('should throw AdapterNotFoundError when getting unregistered adapter', () => {
    expect(() => registry.getAdapter('openai-compatible')).toThrow(AdapterNotFoundError)
  })

  it('should return isInitialized after initAdapters', () => {
    registry.register(new MockAdapter())
    expect(registry.isInitialized()).toBe(false)
  })
})

describe('getCurrentAdapter', () => {
  afterEach(() => {
    adapterRegistry.reset()
  })

  it('should throw AdapterNotInitializedError when registry not initialized', () => {
    expect(() => getCurrentAdapter()).toThrow(AdapterNotInitializedError)
  })

  it('should return anthropic adapter after initAdapters', () => {
    initAdapters()
    const adapter = getCurrentAdapter()
    expect(adapter.protocolType).toBe('anthropic')
    expect(adapter.providerName).toBe('Anthropic')
  })
})