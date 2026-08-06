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

export type ScopedLspServerConfig = Record<string, unknown>
export type LspServerState = string
