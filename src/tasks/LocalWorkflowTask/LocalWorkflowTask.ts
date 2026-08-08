import type { Task, TaskStateBase } from '../../Task.js'

export const LocalWorkflowTask: Task = {
  name: 'LocalWorkflowTask',
  type: 'local_workflow',
  async kill() {},
}

export type LocalWorkflowTaskState = TaskStateBase & {
  type: 'local_workflow'
  [key: string]: unknown
}

export function isLocalWorkflowTask(_value: unknown): boolean {
  return false
}

// Ant-only workflow scripts module — MiniClaude keeps these as no-op stubs so
// BackgroundTasksDialog's feature-gated calls typecheck (feature('WORKFLOW_SCRIPTS')
// is always false, so they're dead at runtime).
export function killWorkflowTask(_taskId: string, _setAppState?: unknown): void {}

export function skipWorkflowAgent(
  _taskId: string,
  _agentId: unknown,
  _setAppState?: unknown,
): void {}

export function retryWorkflowAgent(
  _taskId: string,
  _agentId: unknown,
  _setAppState?: unknown,
): void {}
