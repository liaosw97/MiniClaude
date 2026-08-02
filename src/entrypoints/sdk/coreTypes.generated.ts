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

export type SDKAssistantMessageError = SDKBaseMessage & {
    type: 'assistant_error';
    message?: string;
};

export type SDKPartialAssistantMessage = SDKBaseMessage & {
    type: 'assistant_partial';
    delta?: string;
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
};

export type SDKToolProgressMessage = SDKBaseMessage & {
    type: 'tool_progress';
    data?: Record<string, unknown>;
};

export type SDKPermissionDenial = SDKBaseMessage & {
    type: 'permission_denial';
    mode?: PermissionMode;
    toolName?: string;
};

export type SDKRateLimitInfo = {
    remaining?: number;
    resetAt?: string;
};

export type SDKUserMessage = SDKBaseMessage & {
    type: 'user';
    message?: { content?: unknown };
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
    event?: HookEvent;
    [key: string]: unknown;
};

export type HookJSONOutput = {
    continue?: boolean;
    stopReason?: string;
    message?: string;
    decision?: 'allow' | 'deny' | 'ask';
    [key: string]: unknown;
};

export type SyncHookJSONOutput = HookJSONOutput;

export type AsyncHookJSONOutput = HookJSONOutput & {
    waitMs?: number;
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
    | SDKAssistantMessageError
    | SDKCompactBoundaryMessage
    | SDKPartialAssistantMessage
    | SDKPermissionDenial
    | SDKResultMessage
    | SDKStatusMessage
    | SDKSystemMessage
    | SDKToolProgressMessage
    | SDKUserMessage
    | SDKUserMessageReplay;
