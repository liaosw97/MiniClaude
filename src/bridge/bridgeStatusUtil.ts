// Stub — bridge feature removed in MiniClaude. All functions accept the
// call shapes used by consumers (print.ts, BridgeDialog.tsx,
// PromptInputFooter.tsx, useReplBridge.tsx) while ignoring their arguments.
// getBridgeStatus returns the { label, color } shape consumers destructure;
// the rest keep the removal contract verified by
// tests/bridge/bridgeStatusUtil.test.ts.

export const FAILED_FOOTER_TEXT = ''
export function buildActiveFooterText(_url?: string) {
  return ''
}
export function buildIdleFooterText(_url?: string) {
  return ''
}
export function getBridgeStatus(_params?: Record<string, unknown>) {
  return { label: 'Remote Control connecting\u2026', color: 'warning' as const }
}
export function buildBridgeConnectUrl(
  _environmentId?: string,
  _ingressUrl?: string,
) {
  return null
}
export function computeGlimmerIndex(_f: number, _w: number) {
  return -100
}
export function computeShimmerSegments(_t: string, _g: number) {
  return []
}
export const SHIMMER_INTERVAL_MS = 200
