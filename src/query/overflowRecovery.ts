interface OverflowRecoveryOptions<T> {
  messages: T[]
  compact: () => Promise<T[]>
  measure: (messages: T[]) => number
  measureHistory?: (messages: T[]) => number
  aborted: () => boolean
}

/** Attempt one compaction and return its replacement only when it reduces context. */
export async function tryCompactForOverflow<T>(
  { messages, compact, measure, measureHistory, aborted }: OverflowRecoveryOptions<T>,
): Promise<T[] | undefined> {
  if (aborted()) return undefined
  const before = measure(messages)
  try {
    const replacement = await compact()
    const replacementTokens = measure(replacement)
    const madeTokenProgress = replacementTokens < before
    const madeHistoryProgress = replacementTokens === before
      && measureHistory !== undefined
      && measureHistory(replacement) < measureHistory(messages)
    if (aborted() || (!madeTokenProgress && !madeHistoryProgress)) return undefined
    return replacement
  } catch {
    return undefined
  }
}
