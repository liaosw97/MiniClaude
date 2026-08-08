import type { Task, TaskStateBase } from '../../Task.js'

export const MonitorMcpTask: Task = {
  name: 'MonitorMcpTask',
  type: 'monitor_mcp',
  async kill() {},
}

export type MonitorMcpTaskState = TaskStateBase & {
  type: 'monitor_mcp'
  [key: string]: unknown
}

export function isMonitorMcpTask(_value: unknown): boolean {
  return false
}

export function killMonitorMcp(_taskId: string, _setAppState?: unknown): void {}
