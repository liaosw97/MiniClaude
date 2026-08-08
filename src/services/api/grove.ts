// Stub file — Grove settings removed (Anthropic cloud-only feature)

export type AccountSettings = Record<string, never>

export type GroveConfig = {
  notice_is_grace_period?: boolean
  domain_excluded?: boolean
  [key: string]: unknown
}

export function calculateShouldShowGrove(
  _settings: AccountSettings | null,
  _config: { success: boolean; data: GroveConfig | null },
  _showIfAlreadyViewed: boolean,
): boolean {
  return false
}

export function checkGroveForNonInteractive(): void {}

export function getGroveNoticeConfig(): {
  success: boolean
  data: GroveConfig | null
} {
  return { success: false, data: null }
}

export function getGroveSettings(): AccountSettings | null {
  return null
}

export function markGroveNoticeViewed(): void {}

export async function updateGroveSettings(_enabled: boolean): Promise<void> {}

export function isQualifiedForGrove(): boolean {
  return false
}
