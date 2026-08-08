function readAssistantModeFlag(): boolean {
  return (
    process.env.CLAUDE_CODE_ASSISTANT_MODE === '1' ||
    process.env.CLAUDE_CODE_ASSISTANT_MODE === 'true'
  )
}

export function isAssistantMode(): boolean {
  return readAssistantModeFlag()
}

export function isAssistantModeEnabled(): boolean {
  return readAssistantModeFlag()
}

// KAIROS (ant-only) assistant-team APIs — modules removed in MiniClaude.
// Feature-flagged off at runtime (feature('KAIROS') === false → assistantModule
// is null), these stubs exist only so main.tsx's typed imports typecheck.
export async function initializeAssistantTeam(): Promise<unknown> {
  return undefined
}

export function markAssistantForced(): void {}

export function isAssistantForced(): boolean {
  return false
}

export function getAssistantSystemPromptAddendum(): string {
  return ''
}

export function getAssistantActivationPath(): string {
  return ''
}
