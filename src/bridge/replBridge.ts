// Bridge feature removed in MiniClaude. The interface shape is preserved so
// print.ts's (dead-code, feature-gated) bridge handling typechecks; the
// initReplBridge module is a ghost import that always throws at runtime.

export interface BridgeState {}

export interface ReplBridgeHandle {
  writeMessages(messages: unknown[]): void
  writeSdkMessages(messages: unknown[]): void
  sendResult(): void
  bridgeSessionId: string
  sessionIngressUrl?: string
  environmentId: string
  teardown(): Promise<void>
}
