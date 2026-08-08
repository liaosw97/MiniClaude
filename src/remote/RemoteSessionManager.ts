// Stub file - Remote control functionality has been removed

export interface RemoteSessionConfig {
  sessionId: string
  [key: string]: any
}

export interface RemotePermissionResponse {
  approved?: boolean
  [key: string]: any
}

export class RemoteSessionManager {
  constructor(
    _config?: RemoteSessionConfig,
    _callbacks?: Record<string, unknown>,
  ) {
    throw new Error('Remote control functionality has been removed')
  }

  connect(): void {
    throw new Error('Remote control functionality has been removed')
  }

  disconnect(): void {
    throw new Error('Remote control functionality has been removed')
  }

  reconnect(): void {
    throw new Error('Remote control functionality has been removed')
  }

  cancelSession(): void {
    throw new Error('Remote control functionality has been removed')
  }

  sendMessage(_content?: unknown, _opts?: unknown): Promise<boolean> {
    throw new Error('Remote control functionality has been removed')
  }

  respondToPermissionRequest(
    _requestId?: unknown,
    _response?: RemotePermissionResponse,
  ): void {
    throw new Error('Remote control functionality has been removed')
  }
}

export function createRemoteSessionConfig(...args: any[]): RemoteSessionConfig | null {
  return null
}
