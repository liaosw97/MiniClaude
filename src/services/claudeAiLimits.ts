// Stub file — Claude AI limits removed (Anthropic cloud-only feature)

type QuotaStatus = 'allowed' | 'allowed_warning' | 'rejected'

export function getRateLimitErrorMessage(
  _limits: ClaudeAILimits,
  _model?: string,
): string | null {
  return null
}

export function getRateLimitWarning(
  _claudeAiLimits?: unknown,
  _model?: string,
): string | null {
  return null
}

export function getUsingOverageText(_claudeAiLimits?: unknown): string {
  return ''
}

export type { RateLimitType } from './rateLimitMessages.js'

export type OverageDisabledReason =
  | 'overage_not_provisioned' // Overage is not provisioned for this org or seat tier
  | 'org_level_disabled' // Organization doesn't have overage enabled
  | 'org_level_disabled_until' // Organization overage temporarily disabled
  | 'out_of_credits' // Organization has insufficient credits
  | 'seat_tier_level_disabled' // Seat tier doesn't have overage enabled
  | 'member_level_disabled' // Account specifically has overage disabled
  | 'seat_tier_zero_credit_limit' // Seat tier has a zero credit limit
  | 'group_zero_credit_limit' // Resolved group limit has a zero credit limit
  | 'member_zero_credit_limit' // Account has a zero credit limit
  | 'org_service_level_disabled' // Org service specifically has overage disabled
  | 'org_service_zero_credit_limit' // Org service has a zero credit limit
  | 'no_limits_configured' // No overage limits configured for account
  | 'unknown' // Unknown reason, should not happen

export type ClaudeAILimits = {
  status: QuotaStatus
  unifiedRateLimitFallbackAvailable: boolean
  resetsAt?: number
  rateLimitType?: string
  utilization?: number
  overageStatus?: QuotaStatus
  overageResetsAt?: number
  overageDisabledReason?: OverageDisabledReason
  isUsingOverage?: boolean
  surpassedThreshold?: number
}

export let currentLimits: ClaudeAILimits = {
  status: 'allowed',
  unifiedRateLimitFallbackAvailable: false,
}

export type RawUtilization = {
  five_hour: {
    utilization: number
    resets_at: string
  }
  seven_day: {
    utilization: number
    resets_at: string
  }
}

export function getRawUtilization(): RawUtilization | null {
  return null
}

type StatusChangeListener = (limits: ClaudeAILimits) => void

export const statusListeners: Set<StatusChangeListener> = new Set()

export function emitStatusChange(): void {}

export async function checkQuotaStatus(): Promise<void> {}

export function extractQuotaStatusFromHeaders(_headers?: Headers): void {}

export function extractQuotaStatusFromError(_error?: unknown): void {}

export function isRateLimitErrorMessage(_text: string): boolean {
  return false
}

export const RATE_LIMIT_ERROR_PREFIXES: readonly string[] = []
