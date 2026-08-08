// OAuth stub - functionality removed

export type CodexTokens = {
  accessToken: string
  refreshToken: string
  expiresAt?: number
  accountId?: string
}

export function runCodexOAuthFlow(): Promise<null> {
  return Promise.resolve(null)
}
