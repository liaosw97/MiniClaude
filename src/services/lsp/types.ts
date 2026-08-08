export type LspServerConfig = {
  command: string
  args?: string[]
  extensionToLanguage?: Record<string, string>
  transport?: 'stdio' | 'pipe' | 'socket' | string
  env?: Record<string, string>
  initializationOptions?: Record<string, unknown>
  settings?: Record<string, unknown>
  [key: string]: unknown
}

export type ScopedLspServerConfig = LspServerConfig & {
  name?: string
  workspaceFolder?: string
  maxRestarts?: number
  startupTimeout?: number
  shutdownTimeout?: number
  restartOnCrash?: boolean
  scope?: string
}
export type LspServerState = string
