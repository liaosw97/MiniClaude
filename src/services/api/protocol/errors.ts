// MiniClaude/src/services/api/protocol/errors.ts

export interface ProtocolErrorOptions {
  statusCode: number
  message: string
  shouldRetry: boolean
  requestId?: string
  providerName?: string
}

export class ProtocolError extends Error {
  readonly statusCode: number
  readonly shouldRetry: boolean
  readonly requestId?: string
  readonly providerName?: string

  constructor(opts: ProtocolErrorOptions) {
    super(opts.message)
    this.name = 'ProtocolError'
    this.statusCode = opts.statusCode
    this.shouldRetry = opts.shouldRetry
    this.requestId = opts.requestId
    this.providerName = opts.providerName
  }
}

export class AdapterNotInitializedError extends Error {
  constructor() {
    super('Adapter registry not initialized. Call initAdapters() before getCurrentAdapter().')
    this.name = 'AdapterNotInitializedError'
  }
}

export class AdapterNotFoundError extends Error {
  constructor(protocolType: string) {
    super(`Adapter not found for protocol type "${protocolType}". Call initAdapters() or register a compatible adapter.`)
    this.name = 'AdapterNotFoundError'
  }
}