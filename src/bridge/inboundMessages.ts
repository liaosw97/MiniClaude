// Stub — bridge feature removed. Signature matches the reference; returns
// undefined so callers (print.ts bridge path) short-circuit on `if (!fields)`.

export function extractInboundMessageFields(
  _msg: unknown,
): { content: string; uuid: string | undefined } | undefined {
  return undefined
}
