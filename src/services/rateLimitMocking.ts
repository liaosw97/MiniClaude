// Stub file — rate limit mocking removed (Anthropic cloud-only feature)

export function processRateLimitHeaders<T>(headers: T): T {
  return headers
}

export function shouldProcessRateLimits(_isSubscriber: boolean): boolean {
  return false
}

export function checkMockRateLimitError(
  _model?: string,
  _wasFastModeActive?: boolean,
): null {
  return null
}

export function isMockRateLimitError(_error?: unknown): boolean {
  return false
}

export function shouldProcessMockLimits(): boolean {
  return false
}
