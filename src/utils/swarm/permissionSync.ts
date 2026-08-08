// Stub file - Swarm functionality has been removed

export function syncPermissionToWorkers(...args: any[]): void {
  // No-op
}

export function syncSandboxPermissionToWorkers(...args: any[]): void {
  // No-op
}

export function isSwarmWorker(...args: any[]): boolean {
  return false
}

export async function pollForResponse(...args: any[]): Promise<any> {
  return null
}

export function removeWorkerResponse(...args: any[]): void {
  // No-op
}

export function createPermissionRequest(...args: any[]): any {
  return null
}

export async function sendPermissionRequestViaMailbox(...args: any[]): Promise<void> {
  // No-op
}

export async function sendPermissionResponseViaMailbox(...args: any[]): Promise<void> {
  // No-op
}

export function generateSandboxRequestId(...args: any[]): string {
  return ''
}

export async function sendSandboxPermissionRequestViaMailbox(...args: any[]): Promise<boolean> {
  // No-op — mailbox transport removed; always report "not sent" so
  // callers fall back to local permission handling.
  return false
}

export async function sendSandboxPermissionResponseViaMailbox(...args: any[]): Promise<void> {
  // No-op
}

export type PermissionResponse = {
  requestId: string
  decision: 'approved' | 'denied'
  timestamp?: string
  reason?: string
  feedback?: string
  updatedInput?: Record<string, unknown>
  permissionUpdates?: unknown[]
  [key: string]: unknown
}
