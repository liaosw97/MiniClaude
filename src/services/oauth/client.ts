// OAuth stub - functionality removed
// This file provides empty implementations to maintain compatibility

import type { OAuthTokens } from './types.js'

export function getOrganizationUUID(): Promise<string | null> {
  return Promise.resolve(null)
}

export function isOAuthTokenExpired(): boolean {
  return true
}

export function refreshOAuthToken(
  _refreshToken?: string,
  _options?: { scopes?: string[] },
): Promise<OAuthTokens> {
  return Promise.resolve({})
}

export function shouldUseClaudeAIAuth(_scopes?: string[]): boolean {
  return false
}

export function populateOAuthAccountInfoIfNeeded(): Promise<void> {
  return Promise.resolve()
}

export function createAndStoreApiKey(
  _accessToken?: string,
): Promise<{ key: string } | null> {
  return Promise.resolve(null)
}

export function fetchAndStoreUserRoles(_accessToken?: string): Promise<void> {
  return Promise.resolve()
}

export function storeOAuthAccountInfo(
  _info?: Record<string, unknown>,
): void {
  // No-op
}
