// OAuth stub - functionality removed
// 类型按参考源码补齐（宽松结构）

import type { OAuthProfile } from './getOauthProfile.js'

export type OAuthTokens = {
  accessToken?: string
  refreshToken?: string
  expiresAt?: number
  scopes?: string[]
  profile?: OAuthProfile
  tokenAccount?: { uuid: string; emailAddress?: string; organizationUuid?: string }
  [key: string]: unknown
}

export type SubscriptionType = 'free' | 'pro' | 'team' | string | null
export type BillingType = string
export type OAuthProfileResponse = Record<string, unknown>
export type ReferralEligibilityResponse = Record<string, unknown>
export type ReferralRedemptionsResponse = {
  redemptions?: Array<{ redeemed?: boolean; date?: string }>
  limit?: number
  [key: string]: unknown
}
export type ReferrerRewardInfo = Record<string, unknown>
