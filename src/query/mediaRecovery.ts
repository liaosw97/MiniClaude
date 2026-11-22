/**
 * Media-size overflow recovery: strip oversized image/document blocks and
 * retry the turn once.
 *
 * Why this lives outside `services/compact/reactiveCompact.ts`: that module is
 * an Anthropic ant-only feature that was dead-code-eliminated out of external
 * builds (`feature('REACTIVE_COMPACT') ? ... : null`). Media recovery does not
 * depend on any cache or summary semantics — an image/PDF that the model
 * refuses is fixable by not sending it — so it is implemented as a standalone
 * path in the query loop instead of behind that gate.
 *
 * Anti-spiral rule: recovery is possible only while the turn still contains
 * strippable media. `countMedia` before/after the strip decides both whether to
 * withhold the error and whether to retry, so a failed strip surfaces the
 * original error instead of looping.
 */

export interface MediaStripRetryOptions<T> {
  messages: T[]
  /** A previous iteration already stripped this turn — do not strip twice. */
  hasAttempted: boolean
  strip: (messages: T[]) => T[]
  countMedia: (messages: T[]) => number
  aborted: () => boolean
}

export type MediaStripRetryOutcome<T> =
  | { ok: true; messages: T[]; mediaStripped: number }
  | {
      ok: false
      reason: 'already_attempted' | 'aborted' | 'media_unstrippable'
    }

/**
 * Attempt one media strip. Returns the stripped messages only when the media
 * count actually dropped; every other case returns a reason so callers can
 * surface the withheld error rather than retry.
 */
export function tryStripMediaForOverflow<T>({
  messages,
  hasAttempted,
  strip,
  countMedia,
  aborted,
}: MediaStripRetryOptions<T>): MediaStripRetryOutcome<T> {
  if (hasAttempted) return { ok: false, reason: 'already_attempted' }
  if (aborted()) return { ok: false, reason: 'aborted' }

  const before = countMedia(messages)
  if (before === 0) return { ok: false, reason: 'media_unstrippable' }

  const stripped = strip(messages)
  const after = countMedia(stripped)
  if (after >= before) return { ok: false, reason: 'media_unstrippable' }

  return { ok: true, messages: stripped, mediaStripped: before - after }
}

/**
 * Count image/document blocks the strip step is able to remove.
 *
 * MUST stay in sync with `services/compact/compact.ts#stripImagesFromMessages`:
 * same message scope (user messages only) and same nesting (media directly in
 * `content` plus media inside `tool_result.content`). If the strip reaches a
 * block this counter misses, the strip looks like a no-op and recovery is
 * skipped; if the counter sees a block the strip misses, recovery retries
 * forever. Both failure modes are worse than a slightly wider count.
 */
export function countMediaBlocks(messages: readonly unknown[]): number {
  let total = 0
  for (const message of messages) {
    if (!message || typeof message !== 'object') continue
    const candidate = message as {
      type?: unknown
      message?: { content?: unknown }
    }
    if (candidate.type !== 'user') continue
    const content = candidate.message?.content
    if (!Array.isArray(content)) continue
    total += countMediaInBlocks(content)
  }
  return total
}

function countMediaInBlocks(blocks: readonly unknown[]): number {
  let total = 0
  for (const block of blocks) {
    if (!block || typeof block !== 'object') continue
    const candidate = block as { type?: unknown; content?: unknown }
    if (candidate.type === 'image' || candidate.type === 'document') {
      total += 1
      continue
    }
    if (candidate.type === 'tool_result' && Array.isArray(candidate.content)) {
      total += countMediaInBlocks(candidate.content)
    }
  }
  return total
}
