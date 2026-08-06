// Stub file - Swarm functionality has been removed

/**
 * Configuration for spawning an in-process teammate.
 */
export type InProcessSpawnConfig = {
  /** Display name for the teammate, e.g., "researcher" */
  name: string
  /** Team this teammate belongs to */
  teamName: string
  /** Initial prompt/task for the teammate */
  prompt: string
  /** Optional UI color for the teammate */
  color?: string
  /** Whether teammate must enter plan mode before implementing */
  planModeRequired: boolean
  /** Optional model override for this teammate */
  model?: string
}

export async function killInProcessTeammate(...args: any[]): Promise<void> {
  // No-op
}

export async function spawnInProcessTeammate(...args: any[]): Promise<any> {
  throw new Error('In-process teammates have been removed')
}
