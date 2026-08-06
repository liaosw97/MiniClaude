// Stub file - Swarm functionality has been removed
// 类型按参考源码补齐（供调用方类型检查）

export type BackendType = 'tmux' | 'iterm2' | 'in-process'
export type PaneBackendType = 'tmux' | 'iterm2'

export function isPaneBackend(...args: any[]): boolean {
  return false
}

export type TeammateBackend = any
