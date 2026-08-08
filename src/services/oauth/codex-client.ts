// OAuth stub - functionality removed

export type CodexTokens = {
  accessToken: string
  refreshToken: string
  expiresAt?: number
  accountId?: string
}

export function runCodexOAuthFlow(
  _onUrl?: (url: string) => void,
): Promise<CodexTokens | null> {
  return Promise.resolve(null)
}
