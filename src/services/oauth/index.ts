// OAuth stub - functionality removed

import type { OAuthTokens } from './types.js'

export class OAuthService {
  static getInstance() {
    return new OAuthService()
  }

  async login() {
    throw new Error('OAuth login is not supported')
  }

  async logout() {
    throw new Error('OAuth logout is not supported')
  }

  // Method shapes preserved so print.ts's claude_oauth_* control handlers
  // typecheck. Runtime behavior: flow rejects immediately → the CLI sends a
  // control error response back to the SDK consumer.
  async startOAuthFlow(
    _authURLHandler: (url: string, automaticUrl?: string) => Promise<void>,
    _options?: Record<string, unknown>,
  ): Promise<OAuthTokens> {
    throw new Error('OAuth login is not supported')
  }

  handleManualAuthCodeInput(_params: {
    authorizationCode: string
    state: string
  }): void {
    // no-op
  }

  cleanup(): void {
    // no-op
  }
}
