// Stub file — referral program removed (Anthropic cloud-only feature)

export type PassesEligibility = {
  eligible: boolean
  hasCache: boolean
  referral_code_details?: {
    referral_link: string
    campaign: string
  }
  referrer_reward?: Record<string, unknown>
}

export type ReferralRedemptionsResponse = {
  redemptions?: Array<{ redeemed?: boolean; date?: string }>
  limit?: number
}

export async function fetchReferralRedemptions(
  _campaign: string,
): Promise<ReferralRedemptionsResponse> {
  return { redemptions: [], limit: 0 }
}

export function formatCreditAmount(_amount: unknown): string | null {
  return null
}

export function getCachedReferrerReward(): number | null {
  return null
}

export function getCachedRemainingPasses(): number {
  return 0
}

export async function getCachedOrFetchPassesEligibility(): Promise<PassesEligibility> {
  return { eligible: false, hasCache: false }
}

export function checkCachedPassesEligibility(): PassesEligibility {
  return { eligible: false, hasCache: false }
}

export async function prefetchPassesEligibility(): Promise<void> {}
