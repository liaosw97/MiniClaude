import type { BetaUsage } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs';
import type { BetaContentBlockParam as ContentBlockParam } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs';
import type { UUID } from 'crypto';

/**
 * Core message types.
 *
 * NOTE: Reconstructed from consumer usage (the file was missing from the repo).
 * Messages are SDK-nested: `msg.message` holds the API message payload and
 * `msg` adds UI/render metadata on top.
 */

export type MessageOrigin =
    | 'user'
    | 'assistant'
    | 'system'
    | 'attachment'
    | 'grouped_tool_use'
    | 'collapsed_read_search'
    | 'progress'
    | 'bagel_console'
    | 'mcp_instructions_delta'
    | 'output_style'
    | 'edited_text_file'
    | 'edited_image_file'
    | 'opened_file_in_ide'
    | 'todo_update'
    | 'pen_mode_enter';

export interface SDKBaseMessage {
    role?: 'user' | 'assistant';
    content?: ContentBlockParam[] | string | null;
    id?: string;
    model?: string;
    usage?: Partial<BetaUsage>;
    stop_reason?: string | null;
}

export interface SDKUserMessage extends SDKBaseMessage {
    role: 'user';
    content: ContentBlockParam[] | string;
}

export interface SDKAssistantMessage extends SDKBaseMessage {
    role: 'assistant';
    content: ContentBlockParam[];
}

export interface MessageBase {
    type: string;
    /** Nested SDK message payload (present on user/assistant messages). */
    message?: SDKBaseMessage;
    isMeta?: boolean;
    timestamp?: string;
    uuid?: UUID | string;
    parentUuid?: string;
    agentId?: string;
    taskId?: string;
    sessionId?: string;
    hidden?: boolean;
    isApiErrorMessage?: boolean;
    isCompactSummary?: boolean;
    isVisibleInTranscriptOnly?: boolean;
    [key: string]: unknown;
}

export interface UserMessage extends MessageBase {
    type: 'user';
    message: SDKUserMessage;
    isMeta: boolean;
    timestamp: string;
    uuid: string;
    parentUuid?: string;
    toolUseResult?: ToolUseResult;
    toolUseResults?: ToolUseResult[];
    images?: string[];
    files?: unknown[];
    attachments?: unknown[];
    hasBlockedContent?: boolean;
    model?: string;
}

export interface AssistantMessage extends MessageBase {
    type: 'assistant';
    message: SDKAssistantMessage;
    isMeta: boolean;
    timestamp: string;
    uuid: string;
    parentUuid?: string;
    model?: string;
    stopReason?: string;
    toolUseIDs?: string[];
    toolUseResults?: ToolUseResult[];
    images?: string[];
    files?: unknown[];
    hasBlockedContent?: boolean;
}

export interface ToolUseResult {
    toolName: string;
    toolUseID: string;
    tool_use_id?: string;
    filePath?: string;
    content?: string;
    isHidden?: boolean;
    output?: string;
    truncated?: boolean;
    is_error?: boolean;
}

export type SystemMessageLevel = 'info' | 'error' | 'warning' | 'success' | 'debug';

export interface SystemMessage extends MessageBase {
    type: 'system';
    subtype: string;
    level?: SystemMessageLevel;
    toolUseID?: string;
    preventContinuation?: boolean;
    /** Present on compacted transcript headings. */
    compactMetadata?: unknown;
    /** Model used when this system message was generated. */
    model?: string;
    /** Flag for assistant-authored messages surfaced under system type. */
    isMeta?: boolean;
}

export interface SystemInformationalMessage extends SystemMessage {
    subtype: 'informational';
    level: SystemMessageLevel;
}

export interface SystemErrorApiMessage extends SystemMessage {
    subtype: 'error';
    level: 'error';
}

export interface SystemAPIErrorMessage extends SystemMessage {
    subtype: 'api_error';
    level: 'error';
    apiError?: {
        message?: string;
        type?: string;
        code?: string;
        status?: number;
        /** Raw SDK error payload. */
        error?: unknown;
    };
}

export interface SystemPermissionRetryMessage extends SystemMessage {
    subtype: 'permission_retry';
    commands: string[];
    level: 'info';
}

export interface SystemBridgeStatusMessage extends SystemMessage {
    subtype: 'bridge_status';
    url: string;
    upgradeNudge?: string;
    level?: SystemMessageLevel;
}

export interface SystemScheduledTaskFireMessage extends SystemMessage {
    subtype: 'scheduled_task_fire';
    level?: SystemMessageLevel;
}

export interface SystemStopHookSummaryMessage extends SystemMessage {
    subtype: 'stop_hook_summary';
    hookCount: number;
    hookInfos: unknown[];
    hookErrors: string[];
    preventedContinuation: boolean;
    stopReason?: string;
    hasOutput: boolean;
    level: SystemMessageLevel;
}

export interface SystemMemorySavedMessage extends SystemMessage {
    subtype: 'memory_saved';
    level?: SystemMessageLevel;
    memory?: unknown;
}

export interface SystemSuccessMessage extends SystemMessage {
    subtype: 'success';
    level: 'success';
}

export interface HookResultMessage extends SystemMessage {
    subtype: 'hook_result';
    hookName?: string;
    hookResult?: {
        hookSpecificOutput?: {
            hookEventName?: string;
            decision?: string;
            reason?: string;
            askReason?: string;
            suppressOutput?: boolean;
            permissionDecision?: string;
            canUseTool?: string;
        };
        hookSpecificOutputRaw?: string;
        permissionDecision?: unknown;
    };
    decision?: string;
    reason?: string;
    success?: boolean;
}

export interface ProgressMessage extends SystemMessage {
    subtype: 'progress';
    progress?: unknown;
}

export interface SpeculationAcceptMessage extends SystemMessage {
    subtype: 'speculation_accept';
    level?: SystemMessageLevel;
}

export interface ToolUseSummaryMessage extends SystemMessage {
    subtype: 'tool_use_summary';
    level?: SystemMessageLevel;
}

export interface TombstoneMessage extends SystemMessage {
    subtype: 'tombstone';
    level?: SystemMessageLevel;
}

export interface QueuedMessage extends SystemMessage {
    subtype: 'queued';
    level?: SystemMessageLevel;
}

/** Attribution snapshot message carrying the session id it snapshotted. */
export interface AttributionSnapshotMessage extends SystemMessage {
    subtype: 'attribution_snapshot';
    sessionId: string;
    eventType?: string;
    attribution?: unknown;
    /** Start/end offsets of the snapshot in the transcript. */
    startOffset?: number;
    endOffset?: number;
}

/** Grouped tool-use expansion (UI-only, expands into child messages). */
export interface GroupedToolUseMessage extends Omit<AssistantMessage, 'type'> {
    type: 'grouped_tool_use';
    messages: AssistantMessage[];
    toolUseID: string;
    isGrouped: boolean;
}

/** Message carrying image/search payloads rendered in the transcript. */
export interface AttachmentMessage extends MessageBase {
    type: 'attachment' | 'user';
    subtype?: string;
    attachments?: unknown[];
    files?: unknown[];
    message?: SDKBaseMessage;
    /** Original attachment payload before normalization. */
    attachment?: unknown;
    toolUseResult?: ToolUseResult;
}

export interface NormalizedUserMessage extends UserMessage {
    normalized?: boolean;
}

export interface NormalizedMessage extends MessageBase {
    type: string;
    subtype?: string;
    level?: SystemMessageLevel;
    toolUseResult?: ToolUseResult;
    toolUseResults?: ToolUseResult[];
    message?: SDKBaseMessage;
    [key: string]: unknown;
}

export type RenderableMessage = NormalizedMessage;

export type PartialCompactDirection = 'topic' | 'helpful_snippet';

export type SystemMessageUnion =
    | SystemInformationalMessage
    | SystemAPIErrorMessage
    | SystemPermissionRetryMessage
    | SystemBridgeStatusMessage
    | SystemScheduledTaskFireMessage
    | SystemStopHookSummaryMessage
    | SystemMemorySavedMessage
    | HookResultMessage
    | ProgressMessage
    | SpeculationAcceptMessage
    | ToolUseSummaryMessage
    | TombstoneMessage
    | QueuedMessage
    | SystemSuccessMessage
    | AttributionSnapshotMessage;

export type Message = UserMessage | AssistantMessage | SystemMessageUnion | GroupedToolUseMessage | AttachmentMessage;
