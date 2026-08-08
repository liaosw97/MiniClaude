import type {
  SSHSessionManager,
  SSHSessionPermissionRequest,
} from './SSHSessionManager.js'

/**
 * SSH session stub — shape reconstructed from useSSHSession.ts consumer
 * usage. The real implementation (child process + auth proxy) lived in the
 * removed remote-control pipeline; createSSHSession returns an empty stub.
 */
export type SSHSessionCallbacks = {
  onMessage: (message: { type: string; subtype?: string }) => void
  onPermissionRequest: (
    request: SSHSessionPermissionRequest,
    requestId: string,
  ) => void
  onConnected: () => void
  onReconnecting: (attempt: number, max: number) => void
  onDisconnected: () => void
  onError: (error: { message: string }) => void
}

export type SSHSession = {
  createManager: (callbacks: SSHSessionCallbacks) => SSHSessionManager
  getStderrTail: () => string
  proc: { exitCode: number | null; signalCode: string | null }
  proxy: { stop: () => void }
}

export async function createSSHSession(): Promise<SSHSession> {
  return {} as SSHSession
}
