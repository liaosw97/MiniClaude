import type { BetaRawMessageStreamEvent } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs';

export type PermissionMode = 'default' | 'acceptEdits' | 'bypassPermissions' | 'plan' | 'dontAsk';

export type ExitReason = 'clear' | 'resume' | 'logout' | 'prompt_input_exit' | 'other' | 'bypass_permissions_disabled';

export type HookEvent =
    | 'PreToolUse'
    | 'PostToolUse'
    | 'PostToolUseFailure'
    | 'Notification'
    | 'UserPromptSubmit'
    | 'SessionStart'
    | 'SessionEnd'
    | 'Stop'
    | 'StopFailure'
    | 'SubagentStart'
    | 'SubagentStop'
    | 'PreCompact'
    | 'PostCompact'
    | 'PermissionRequest'
    | 'PermissionDenied'
    | 'Setup'
    | 'TeammateIdle'
    | 'TaskCreated'
    | 'TaskCompleted'
    | 'Elicitation'
    | 'ElicitationResult'
    | 'ConfigChange'
    | 'WorktreeCreate'
    | 'WorktreeRemove'
    | 'InstructionsLoaded'
    | 'CwdChanged'
    | 'FileChanged';

export type ModelUsage = {
    costUSD?: number;
    inputTokens?: number;
    outputTokens?: number;
    cacheCreationInputTokens?: number;
    cacheReadInputTokens?: number;
    [key: string]: number | undefined;
};

export type SDKStatus = 'compacting' | string | null;

export type SDKBaseMessage = {
    type: string;
    subtype?: string;
    uuid?: string;
    session_id?: string;
    [key: string]: unknown;
};

export type SDKAssistantMessage = SDKBaseMessage & {
    type: 'assistant';
    message?: { content?: unknown[] };
};

export type SDKAssistantMessageError =
    | 'authentication_failed'
    | 'billing_error'
    | 'rate_limit'
    | 'invalid_request'
    | 'server_error'
    | 'unknown'
    | 'max_output_tokens';

export type SDKPartialAssistantMessage = SDKBaseMessage & {
    type: 'stream_event';
    event: BetaRawMessageStreamEvent;
    parent_tool_use_id: string | null;
};

export type SDKResultMessage = SDKBaseMessage & {
    type: 'result';
    is_error?: boolean;
    result?: string;
    duration_ms?: number;
    total_cost_usd?: number;
};

export type SDKStatusMessage = SDKBaseMessage & {
    type: 'status';
    status: SDKStatus;
};

export type SDKSystemMessage = SDKBaseMessage & {
    type: 'system';
    content?: string;
};

export type SDKCompactBoundaryMessage = SDKSystemMessage & {
    subtype: 'compact_boundary' | 'microcompact_boundary';
    compact_metadata: {
        trigger: 'manual' | 'auto';
        pre_tokens: number;
        preserved_segment?: {
            head_uuid: string;
            anchor_uuid: string;
            tail_uuid: string;
        };
    };
};

export type SDKToolProgressMessage = SDKBaseMessage & {
    type: 'tool_progress';
    data?: Record<string, unknown>;
};

export type SDKPermissionDenial = {
    tool_name: string;
    tool_use_id: string;
    tool_input: Record<string, unknown>;
};

export type SDKToolUseSummaryMessage = SDKBaseMessage & {
    type: 'tool_use_summary';
    summary: string;
    preceding_tool_use_ids: string[];
};

export type SDKRateLimitInfo = {
    status: 'allowed' | 'allowed_warning' | 'rejected';
    remaining?: number;
    resetAt?: string;
    resetsAt?: number;
    rateLimitType?: string;
    utilization?: number;
    overageStatus?: 'allowed' | 'allowed_warning' | 'rejected';
    overageResetsAt?: number;
    overageDisabledReason?: string;
};

export type SDKUserMessage = SDKBaseMessage & {
    type: 'user';
    message?: { role?: string; content?: unknown };
    parent_tool_use_id?: string | null;
    isSynthetic?: boolean;
    tool_use_result?: unknown;
    priority?: 'now' | 'next' | 'later';
    timestamp?: string;
};

export type SDKUserMessageReplay = SDKUserMessage & {
    isReplay?: boolean;
};

export type SDKSessionInfo = {
    sessionId: string;
    summary?: string;
    cwd?: string;
    createdAt?: string;
    updatedAt?: string;
};

export type PermissionResult =
    | { behavior: 'allow'; updatedInput?: Record<string, unknown> }
    | { behavior: 'deny'; message?: string }
    | { behavior: 'ask'; updatedInput?: Record<string, unknown>; message?: string };

export type HookInput = {
    session_id?: string;
    event?: HookEvent | 'change' | 'add' | 'unlink' | 'setup' | string;
    hook_event_name?: string;
    tool_name?: string;
    tool_input?: unknown;
    tool_use_id?: string;
    tool_response?: unknown;
    transcript_path?: string;
    cwd?: string;
    permission_mode?: string;
    agent_id?: string;
    agent_type?: string;
    source?: string;
    reason?: string;
    error?: string | { type?: string; message?: string };
    file_path?: string;
    load_reason?: string;
    mcp_server_name?: string;
    notification_type?: string;
    trigger?: string;
    [key: string]: unknown;
};

export type HookSpecificOutput = {
    hookEventName: string;
    permissionDecision?: PermissionBehavior;
    permissionDecisionReason?: string;
    updatedInput?: Record<string, unknown>;
    updatedMCPToolOutput?: unknown;
    additionalContext?: string;
    initialUserMessage?: string;
    watchPaths?: string[];
    retry?: boolean;
    decision?: {
        behavior: 'allow' | 'deny';
        updatedInput?: Record<string, unknown>;
        message?: string;
        interrupt?: boolean;
    };
    action?: 'accept' | 'decline' | 'cancel';
    content?: Record<string, unknown>;
    worktreePath?: string;
    [key: string]: unknown;
};

export type HookJSONOutput = {
    continue?: boolean;
    suppressOutput?: boolean;
    stopReason?: string;
    message?: string;
    decision?: 'approve' | 'block';
    reason?: string;
    systemMessage?: string;
    hookSpecificOutput?: HookSpecificOutput;
    [key: string]: unknown;
};

export type SyncHookJSONOutput = HookJSONOutput;

export type AsyncHookJSONOutput = HookJSONOutput & {
    async: true;
    asyncTimeout?: number;
};

// ============================================================================
// Permission Types (aligned with upstream coreSchemas.ts)
// ============================================================================

export type PermissionBehavior = 'allow' | 'deny' | 'ask';

export type PermissionUpdateDestination = 'userSettings' | 'projectSettings' | 'localSettings' | 'session' | 'cliArg';

export type PermissionRuleValue = {
    toolName: string;
    ruleContent?: string;
};

export type PermissionUpdate =
    | {
          type: 'addRules';
          rules: PermissionRuleValue[];
          behavior: PermissionBehavior;
          destination: PermissionUpdateDestination;
      }
    | {
          type: 'replaceRules';
          rules: PermissionRuleValue[];
          behavior: PermissionBehavior;
          destination: PermissionUpdateDestination;
      }
    | {
          type: 'removeRules';
          rules: PermissionRuleValue[];
          behavior: PermissionBehavior;
          destination: PermissionUpdateDestination;
      }
    | {
          type: 'setMode';
          mode: PermissionMode;
          destination: PermissionUpdateDestination;
      }
    | {
          type: 'addDirectories';
          directories: string[];
          destination: PermissionUpdateDestination;
      }
    | {
          type: 'removeDirectories';
          directories: string[];
          destination: PermissionUpdateDestination;
      };

export type PermissionDecisionClassification = 'user_temporary' | 'user_permanent' | 'user_reject';

// ============================================================================
// Hook Input Types (aligned with upstream coreSchemas.ts HookInputSchema)
// ============================================================================

export type BaseHookInput = {
    session_id?: string;
    transcript_path?: string;
    cwd?: string;
    permission_mode?: string;
    agent_id?: string;
    agent_type?: string;
    [key: string]: unknown;
};

export type PreToolUseHookInput = BaseHookInput & {
    hook_event_name: 'PreToolUse';
    tool_name: string;
    tool_input: unknown;
    tool_use_id: string;
};

export type PostToolUseHookInput = BaseHookInput & {
    hook_event_name: 'PostToolUse';
    tool_name: string;
    tool_input: unknown;
    tool_response: unknown;
    tool_use_id: string;
};

export type PostToolUseFailureHookInput = BaseHookInput & {
    hook_event_name: 'PostToolUseFailure';
    tool_name: string;
    tool_input: unknown;
    tool_use_id: string;
    error: string;
    is_interrupt?: boolean;
};

export type PermissionRequestHookInput = BaseHookInput & {
    hook_event_name: 'PermissionRequest';
    tool_name: string;
    tool_input: unknown;
    permission_suggestions?: PermissionUpdate[];
};

export type PermissionDeniedHookInput = BaseHookInput & {
    hook_event_name: 'PermissionDenied';
    tool_name: string;
    tool_input: unknown;
    tool_use_id: string;
    reason: string;
};

export type NotificationHookInput = BaseHookInput & {
    hook_event_name: 'Notification';
    message: string;
    title?: string;
    notification_type: string;
};

export type UserPromptSubmitHookInput = BaseHookInput & {
    hook_event_name: 'UserPromptSubmit';
    prompt: string;
};

export type SessionStartHookInput = BaseHookInput & {
    hook_event_name: 'SessionStart';
    source: 'startup' | 'resume' | 'clear' | 'compact';
    agent_type?: string;
    model?: string;
};

export type SessionEndHookInput = BaseHookInput & {
    hook_event_name: 'SessionEnd';
    reason: ExitReason;
};

export type SetupHookInput = BaseHookInput & {
    hook_event_name: 'Setup';
    trigger: 'init' | 'maintenance';
};

export type StopHookInput = BaseHookInput & {
    hook_event_name: 'Stop';
    stop_hook_active: boolean;
    last_assistant_message?: string;
};

export type StopFailureHookInput = BaseHookInput & {
    hook_event_name: 'StopFailure';
    error: { type?: string; message?: string } | string | undefined;
    error_details?: string;
    last_assistant_message?: string;
};

export type SubagentStartHookInput = BaseHookInput & {
    hook_event_name: 'SubagentStart';
    agent_id: string;
    agent_type: string;
};

export type SubagentStopHookInput = BaseHookInput & {
    hook_event_name: 'SubagentStop';
    stop_hook_active: boolean;
    agent_id: string;
    agent_transcript_path: string;
    agent_type: string;
    last_assistant_message?: string;
};

export type PreCompactHookInput = BaseHookInput & {
    hook_event_name: 'PreCompact';
    trigger: 'manual' | 'auto';
    custom_instructions: string | null;
};

export type PostCompactHookInput = BaseHookInput & {
    hook_event_name: 'PostCompact';
    trigger: 'manual' | 'auto';
    compact_summary: string;
};

export type TeammateIdleHookInput = BaseHookInput & {
    hook_event_name: 'TeammateIdle';
    teammate_name: string;
    team_name: string;
};

export type TaskCreatedHookInput = BaseHookInput & {
    hook_event_name: 'TaskCreated';
    task_id: string;
    task_subject: string;
    task_description?: string;
    teammate_name?: string;
    team_name?: string;
};

export type TaskCompletedHookInput = BaseHookInput & {
    hook_event_name: 'TaskCompleted';
    task_id: string;
    task_subject: string;
    task_description?: string;
    teammate_name?: string;
    team_name?: string;
};

export type ElicitationHookInput = BaseHookInput & {
    hook_event_name: 'Elicitation';
    mcp_server_name: string;
    message: string;
    mode?: 'form' | 'url';
    url?: string;
    elicitation_id?: string;
    requested_schema?: Record<string, unknown>;
};

export type ElicitationResultHookInput = BaseHookInput & {
    hook_event_name: 'ElicitationResult';
    mcp_server_name: string;
    elicitation_id?: string;
    mode?: 'form' | 'url';
    action: 'accept' | 'decline' | 'cancel';
    content?: Record<string, unknown>;
};

export type ConfigChangeSource = 'user_settings' | 'project_settings' | 'local_settings' | 'policy_settings' | 'skills';

export type ConfigChangeHookInput = BaseHookInput & {
    hook_event_name: 'ConfigChange';
    source: ConfigChangeSource;
    file_path?: string;
};

export type InstructionsLoadReason = 'session_start' | 'nested_traversal' | 'path_glob_match' | 'include' | 'compact';

export type InstructionsMemoryType = 'User' | 'Project' | 'Local' | 'Managed';

export type InstructionsLoadedHookInput = BaseHookInput & {
    hook_event_name: 'InstructionsLoaded';
    file_path: string;
    memory_type: InstructionsMemoryType;
    load_reason: InstructionsLoadReason;
    globs?: string[];
    trigger_file_path?: string;
    parent_file_path?: string;
};

export type WorktreeCreateHookInput = BaseHookInput & {
    hook_event_name: 'WorktreeCreate';
    name: string;
};

export type WorktreeRemoveHookInput = BaseHookInput & {
    hook_event_name: 'WorktreeRemove';
    worktree_path: string;
};

export type CwdChangedHookInput = BaseHookInput & {
    hook_event_name: 'CwdChanged';
    old_cwd: string;
    new_cwd: string;
};

export type FileChangedHookInput = BaseHookInput & {
    hook_event_name: 'FileChanged';
    file_path: string;
    event: 'change' | 'add' | 'unlink';
};

export type SDKMessage =
    | SDKAssistantMessage
    | SDKCompactBoundaryMessage
    | SDKPartialAssistantMessage
    | SDKResultMessage
    | SDKStatusMessage
    | SDKSystemMessage
    | SDKToolProgressMessage
    | SDKToolUseSummaryMessage
    | SDKUserMessage
    | SDKUserMessageReplay;

// ============================================================================
// Control/status types (subset used by cli/print.ts etc.)
// ============================================================================

export type ModelInfo = {
    value: string;
    displayName: string;
    description?: string;
    supportsEffort?: boolean;
    supportedEffortLevels?: string[];
    supportsAdaptiveThinking?: boolean;
    supportsFastMode?: boolean;
    supportsAutoMode?: boolean;
    [key: string]: unknown;
};

export type McpServerConfigForProcessTransport = {
    type?: string;
    name?: string;
    command?: string;
    args?: string[];
    url?: string;
    headers?: Record<string, unknown>;
    oauth?: unknown;
    id?: string;
    pluginSource?: string;
    [key: string]: unknown;
};

export type McpServerStatus = {
    name: string;
    status: string;
    serverInfo?: unknown;
    error?: string;
    config?: McpServerConfigForProcessTransport;
    tools?: Array<{ name: string; annotations?: Record<string, unknown> }>;
    capabilities?: { experimental?: Record<string, unknown> };
    [key: string]: unknown;
};

export type RewindFilesResult = {
    canRewind: boolean;
    filesChanged?: string[];
    insertions?: number;
    deletions?: number;
    error?: string;
};

export type ApiKeySource = 'user' | 'project' | 'org' | 'temporary' | 'oauth'
