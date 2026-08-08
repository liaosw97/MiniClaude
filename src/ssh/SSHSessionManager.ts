/**
 * SSH session manager stub. The real implementation lived in the ant-only
 * remote-control pipeline (removed). This class exists so `claude ssh`
 * wiring in useSSHSession.ts keeps its shape; at runtime the manager is
 * never constructed (createSSHSession returns an empty stub).
 */
export type SSHSessionPermissionRequest = {
  tool_name: string
  tool_use_id: string
  description?: string
  input?: unknown
  permission_suggestions?: string[]
  blocked_path?: string
}

export type SSHSessionPermissionResponse = {
  behavior: 'allow' | 'deny'
  message?: string
  updatedInput?: unknown
}

export class SSHSessionManager {
  connect(): void {}
  disconnect(): void {}
  sendMessage(_content: unknown): Promise<boolean> {
    return Promise.resolve(false)
  }
  sendInterrupt(): void {}
  respondToPermissionRequest(
    _requestId: string,
    _response: SSHSessionPermissionResponse,
  ): void {}
}
