import type { InternalPermissionMode } from '../../types/permissions.js'
import type { BetaRawMessageStreamEvent } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs'

// Control protocol types for the SDK boundary.
//
// The request inner union mirrors SDKControlRequestInnerSchema in
// controlSchemas.ts for the subtypes CLI consumers act on. The trailing
// fallback member (`{ subtype: string } & Record<string, never>`) keeps the
// runtime-tolerant nature of the wire format — unrecognized subtypes remain
// addressable (subtype: string) while unknown fields resolve to `never`
// instead of poisoning every property access to `unknown` like a
// `[key: string]: unknown` index signature would.

export type SDKControlInitializeRequest = {
  subtype: 'initialize'
  hooks?: Record<
    string,
    Array<{ matcher?: string; hookCallbackIds: string[]; timeout?: number }>
  >
  sdkMcpServers?: string[]
  jsonSchema?: Record<string, unknown>
  systemPrompt?: string
  appendSystemPrompt?: string
  agents?: Record<string, unknown>
  promptSuggestions?: boolean
  agentProgressSummaries?: boolean
  [key: string]: unknown
}

export type SDKControlCancelRequest = {
  subtype: 'cancel'
  [key: string]: unknown
}

export type SDKControlPermissionRequest = {
  subtype: 'can_use_tool'
  tool_name: string
  input: Record<string, unknown>
  tool_use_id: string
  permission_suggestions?: unknown[]
  blocked_path?: string
  decision_reason?: string
  title?: string
  display_name?: string
  agent_id?: string
  description?: string
  [key: string]: unknown
}

export type SDKControlHookCallbackRequest = {
  subtype: 'hook_callback'
  callback_id: string
  input: unknown
  tool_use_id?: string
  [key: string]: unknown
}

export type SDKControlElicitationRequest = {
  subtype: 'elicitation'
  mcp_server_name: string
  message: string
  mode?: 'form' | 'url'
  url?: string
  elicitation_id?: string
  requested_schema?: Record<string, unknown>
  [key: string]: unknown
}

export type SDKControlMcpMessageRequest = {
  subtype: 'mcp_message'
  server_name: string
  message: unknown
  [key: string]: unknown
}

export type SDKControlSetPermissionModeRequest = {
  subtype: 'set_permission_mode'
  mode: InternalPermissionMode
  ultraplan?: boolean
  [key: string]: unknown
}

export type SDKControlApplyFlagSettingsRequest = {
  subtype: 'apply_flag_settings'
  settings: Record<string, unknown>
  [key: string]: unknown
}

export type SDKControlRequestInner =
  | SDKControlInitializeRequest
  | SDKControlCancelRequest
  | SDKControlPermissionRequest
  | SDKControlHookCallbackRequest
  | SDKControlElicitationRequest
  | SDKControlMcpMessageRequest
  | SDKControlSetPermissionModeRequest
  | SDKControlApplyFlagSettingsRequest
  | ({ subtype: string } & Record<string, never>)

export type SDKControlRequest = {
  type: 'control_request'
  request_id: string
  request: SDKControlRequestInner
}

export type SDKControlInitializeResponse = {
  ok?: boolean
  [key: string]: unknown
}

export type SDKControlMcpSetServersResponse = {
  ok?: boolean
  added: string[]
  removed: string[]
  errors?: Record<string, string>
  [key: string]: unknown
}

export type SDKControlReloadPluginsResponse = {
  ok?: boolean
  [key: string]: unknown
}

export type SDKControlResponsePayload = {
  request_id?: string
  subtype?: string
  response?: unknown
  error?: string
  [key: string]: unknown
}

export type SDKControlResponse = {
  type: 'control_response'
  request_id?: string
  response: SDKControlResponsePayload
}

export type SDKPartialAssistantMessage = {
  type: 'stream_event'
  event: BetaRawMessageStreamEvent
  parent_tool_use_id: string | null
  uuid: string
  session_id: string
  [key: string]: unknown
}

export type StdinMessage = {
  type: string
  [key: string]: unknown
}

export type StdoutMessage = {
  type: string
  [key: string]: unknown
}
