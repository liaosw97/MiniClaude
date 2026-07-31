import { describe, it, expect } from 'vitest'
import { ProtocolError, AdapterNotInitializedError, AdapterNotFoundError } from 'src/services/api/protocol/errors'

describe('ProtocolError', () => {
  it('should create error with all fields', () => {
    const err = new ProtocolError({
      statusCode: 429,
      message: 'Rate limited',
      shouldRetry: true,
      requestId: 'req_123',
      providerName: 'Anthropic',
    })
    expect(err.statusCode).toBe(429)
    expect(err.message).toBe('Rate limited')
    expect(err.shouldRetry).toBe(true)
    expect(err.requestId).toBe('req_123')
    expect(err.providerName).toBe('Anthropic')
    expect(err.name).toBe('ProtocolError')
  })

  it('should support shouldRetry=false errors', () => {
    const err = new ProtocolError({ statusCode: 400, message: 'Bad request', shouldRetry: false })
    expect(err.shouldRetry).toBe(false)
  })

  it('should be instanceof Error', () => {
    const err = new ProtocolError({ statusCode: 500, message: 'Server error', shouldRetry: true })
    expect(err).toBeInstanceOf(Error)
  })
})

describe('AdapterNotInitializedError', () => {
  it('should have correct message', () => {
    const err = new AdapterNotInitializedError()
    expect(err.message).toContain('not initialized')
    expect(err.name).toBe('AdapterNotInitializedError')
  })

  it('should be instanceof Error', () => {
    const err = new AdapterNotInitializedError()
    expect(err).toBeInstanceOf(Error)
  })
})

describe('AdapterNotFoundError', () => {
  it('should have correct message', () => {
    const err = new AdapterNotFoundError('openai-compatible')
    expect(err.message).toContain('openai-compatible')
    expect(err.name).toBe('AdapterNotFoundError')
  })

  it('should be instanceof Error', () => {
    const err = new AdapterNotFoundError('gemini')
    expect(err).toBeInstanceOf(Error)
  })
})