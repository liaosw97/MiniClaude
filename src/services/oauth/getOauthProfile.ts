// OAuth stub - functionality removed

export type OAuthProfile = {
  account: {
    uuid: string
    email?: string
    display_name?: string
    created_at?: string
    has_claude_max?: boolean
    has_claude_pro?: boolean
  }
  organization: {
    uuid: string
    has_extra_usage_enabled?: boolean
    billing_type?: string
    subscription_created_at?: string
  }
}

export function getOauthProfileFromOauthToken(
  _accessToken?: string,
): Promise<OAuthProfile | null> {
  return Promise.resolve(null)
}

export function getOauthProfileFromApiKey(): Promise<OAuthProfile | null> {
  return Promise.resolve(null)
}
