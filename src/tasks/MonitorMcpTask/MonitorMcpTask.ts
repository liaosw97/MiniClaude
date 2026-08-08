import type { TaskStateBase } from '../../Task.js'

export type MonitorMcpTaskState = TaskStateBase & {
  type: 'monitor_mcp'
  [key: string]: unknown
}

export function isMonitorMcpTask(_value: unknown): boolean {
  return false
}

export function killMonitorMcp(_taskId: string, _setAppState?: unknown): void {}
