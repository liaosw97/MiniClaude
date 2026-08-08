import { useEffect } from 'react'

type Props = {
  agentType: string
  scope: unknown
  snapshotTimestamp: string
  onComplete: (choice: 'merge' | 'keep' | 'replace') => void
  onCancel: () => void
}

export function SnapshotUpdateDialog({ onCancel }: Props) {
  useEffect(() => {
    onCancel()
  }, [onCancel])

  return null
}

/**
 * Build the merge prompt shown when a user chooses to merge a pending
 * snapshot update into the main context. Restored as a stub — the full
 * implementation was removed with the snapshot-update flow.
 */
export function buildMergePrompt(agentType: string, memory: unknown): string {
  const memoryText =
    typeof memory === 'string'
      ? memory
      : JSON.stringify(memory ?? null, null, 2)
  return `Merge the saved ${agentType} agent memory into the conversation:\n\n${memoryText}`
}
