/**
 * Stub for inbound bridge attachment resolution — the attachment upload
 * feature is removed from MiniClaude. Callers (print.ts) expect the
 * reference signature: resolve any file_uuid attachments on an inbound
 * user message and return the content unchanged (no attachments in this
 * build), matching reference behavior when no attachments are present.
 */

export async function resolveAndPrepend(
  _msg: unknown,
  content: unknown,
): Promise<unknown> {
  return content
}
