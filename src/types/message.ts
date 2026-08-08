import type { BetaUsage, BetaRawMessageStreamEvent } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs';
import type { BetaContentBlockParam as ContentBlockParam } from '@anthropic-ai/sdk/resources/beta/messages/messages.mjs';
import type { APIError } from '@anthropic-ai/sdk';
import type { UUID } from 'crypto';
import type { Progress } from '../Tool.js';
import type { Attachment } from '../utils/attachments.js';
import type { PermissionMode } from './permissions.js';

/**
 * Core message types.
 *
 * NOTE: Reconstructed from consumer usage (the file was missing from the repo).
 * Messages are SDK-nested: `msg.message` holds the API message payload and
 * `msg` adds UI/render metadata on top.
 */

export type MessageOrigin = {
    kind?: string
    [key: string]: unknown
}

export interface SDKBaseMessage {
    type?: string;
    role?: 'user' | 'assistant';
    content?: ContentBlockParam[] | string | null;
    id?: string;
    model?: string;
    usage?: Partial<BetaUsage>;
    stop_reason?: string | null;
    stop_sequence?: string | null;
    container?: unknown;
    context_management?: unknown;
    thinking?: unknown;
    [key: string]: unknown;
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
    permissionMode?: PermissionMode;
    toolUseResult?: ToolUseResult | unknown;
    toolUseResults?: ToolUseResult[];
    images?: string[];
    imagePasteIds?: number[];
    files?: unknown[];
    attachments?: unknown[];
    hasBlockedContent?: boolean;
    model?: string;
}

export interface AssistantMessage extends MessageBase {
    type: 'assistant';
    message: SDKAssistantMessage;
    isMeta?: boolean;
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

export type SystemMessageLevel = 'info' | 'error' | 'warning' | 'success' | 'debug' | 'suggestion';

export interface SystemMessage extends MessageBase {
    type: 'system';
    subtype: string;
    level?: SystemMessageLevel;
    toolUseID?: string;
    preventContinuation?: boolean;
    /** Present on compacted transcript headings. */
    compactMetadata?: CompactMetadata;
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
    /** Raw SDK error payload (set by createSystemAPIErrorMessage). */
    error?: APIError;
    retryInMs?: number;
    retryAttempt?: number;
    maxRetries?: number;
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
    hookInfos: StopHookInfo[];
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

/** Away-summary system message（远程会话期间生成） */
export interface SystemAwaySummaryMessage extends SystemMessage {
    subtype: 'away_summary';
    content?: string;
}

/** Agents-killed 系统消息（协作场景） */
export interface SystemAgentsKilledMessage extends SystemMessage {
    subtype: 'agents_killed';
}

/** 指标统计系统消息 */
export interface SystemApiMetricsMessage extends SystemMessage {
    subtype: 'api_metrics';
    ttftMs?: number;
    otps?: number;
    isP50?: boolean;
    hookDurationMs?: number;
    turnDurationMs?: number;
    toolDurationMs?: number;
    classifierDurationMs?: number;
    toolCount?: number;
    hookCount?: number;
    classifierCount?: number;
    configWriteCount?: number;
}

/** 单次对话时长统计消息 */
export interface SystemTurnDurationMessage extends SystemMessage {
    subtype: 'turn_duration';
    durationMs?: number;
    budgetTokens?: number;
    budgetLimit?: number;
    budgetNudges?: number;
    messageCount?: number;
}

/** 压缩边界消息 */
export interface SystemCompactBoundaryMessage extends SystemMessage {
    subtype: 'compact_boundary';
    compactMetadata?: CompactMetadata;
}

/** 微压缩边界消息 */
export interface SystemMicrocompactBoundaryMessage extends SystemMessage {
    subtype: 'microcompact_boundary';
}

/** 本地命令执行消息 */
export interface SystemLocalCommandMessage extends SystemMessage {
    subtype: 'local_command';
    content?: string;
    command?: string;
    commandMode?: string;
    isMeta?: boolean;
}

/** 思考过程消息 */
export interface SystemThinkingMessage extends SystemMessage {
    subtype: 'thinking';
}

/** 文件快照消息 */
export interface SystemFileSnapshotMessage extends SystemMessage {
    subtype: 'file_snapshot';
    snapshotFiles?: Array<{ key: string; path: string; content: string }>;
}

/** 压缩元数据 */
export interface CompactMetadata {
    /** 保留段信息（head/anchor/tail UUID 链，由 compact.ts annotateBoundaryWithPreservedSegment 写入） */
    preservedSegment?: PreservedSegment;
    trigger?: 'manual' | 'auto';
    preTokens?: number;
    preCompactDiscoveredTools?: string[];
    [key: string]: unknown;
}

/** 压缩保留段：head=keep[0]、anchor=keep[0] 前驱、tail=keep.at(-1) */
export interface PreservedSegment {
    headUuid: UUID;
    anchorUuid: UUID;
    tailUuid: UUID;
}

/** 折叠阅读搜索分组 */
export interface CollapsedReadSearchGroup {
    type: 'collapsed_read_search';
    searchCount: number;
    readCount: number;
    listCount: number;
    replCount: number;
    memorySearchCount: number;
    memoryReadCount: number;
    memoryWriteCount: number;
    readFilePaths?: string[];
    searchArgs?: string[];
    latestDisplayHint?: string;
    messages: NormalizedMessage[];
    displayMessage?: NormalizedMessage;
    uuid?: string;
    timestamp?: string;
    teamMemorySearchCount?: number;
    teamMemoryReadCount?: number;
    teamMemoryWriteCount?: number;
    mcpCallCount?: number;
    mcpServerNames?: string[];
    bashCount?: number;
    gitOpBashCount?: number;
    commits?: Array<{ kind: string; sha: string }>;
    pushes?: Array<{ branch: string }>;
    branches?: Array<{ action: string; ref: string }>;
    prs?: Array<{ action: string; number: number; url?: string }>;
    hookTotalMs?: number;
    hookCount?: number;
    hookInfos?: StopHookInfo[];
    relevantMemories?: Array<{ path: string; content: string }>;
    toolUses?: NormalizedAssistantMessage[];
    [key: string]: unknown;
}

/** 可折叠消息（UI 折叠展示） */
export type CollapsibleMessage =
  | AssistantMessage
  | UserMessage
  | GroupedToolUseMessage

/** 标准化 assistant 消息 */
export type NormalizedAssistantMessage<T = unknown> = AssistantMessage;

/** 流式事件（宽松结构） */
export type StreamEvent = {
    type: 'stream_event';
    /** Raw Anthropic SDK stream event (message_start / content_block_delta / ...). */
    event: BetaRawMessageStreamEvent;
    /** Time to first token, present on message_start events. */
    ttftMs?: number;
    [key: string]: unknown;
};

/** 请求开始事件 */
export type RequestStartEvent = {
    type: 'stream_request_start';
    requestId?: string;
    [key: string]: unknown;
};

/** Stop hook 信息 */
export type StopHookInfo = {
    hookName?: string;
    durationMs?: number;
    [key: string]: unknown;
};

export interface HookResultMessage extends AttachmentMessage {
    hookName?: unknown;
    hookResult?: unknown;
    decision?: unknown;
    reason?: unknown;
    success?: unknown;
}

export type ProgressMessage<P extends Progress = Progress> = {
    type: 'progress';
    data: P;
    message?: SDKBaseMessage;
    toolUseID?: string;
    parentToolUseID?: string;
    hookEvent?: string;
    uuid?: string;
    timestamp?: string;
    [key: string]: unknown;
};

export interface SpeculationAcceptMessage extends SystemMessage {
    subtype: 'speculation_accept';
    level?: SystemMessageLevel;
}

export interface ToolUseSummaryMessage extends MessageBase {
    type: 'tool_use_summary';
    subtype?: string;
    level?: SystemMessageLevel;
    summary?: string;
    precedingToolUseIds?: string[];
}

export interface TombstoneMessage extends MessageBase {
    type: 'tombstone';
    subtype?: string;
    level?: SystemMessageLevel;
    toolUseID?: string;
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
    toolName?: string;
    toolUseID?: string;
    isGrouped?: boolean;
    /** Tool results (normalized user messages carrying tool_result content). */
    results?: NormalizedUserMessage[];
    // MessageBase's index signature makes Omit drop explicit props;
    // restore message so `.message.content` stays typed.
    message: SDKAssistantMessage;
}

/** Message carrying image/search payloads rendered in the transcript. */
export interface AttachmentMessage<T = Attachment> extends MessageBase {
    type: 'attachment' | 'user';
    subtype?: string;
    attachments?: unknown[];
    files?: unknown[];
    imagePasteIds?: number[];
    message?: SDKBaseMessage;
    /** Original attachment payload before normalization. */
    attachment?: T;
    toolUseResult?: ToolUseResult;
}

export interface NormalizedUserMessage extends UserMessage {
    normalized?: boolean;
}

export type NormalizedMessage =
  | NormalizedUserMessage
  | NormalizedAssistantMessage
  | ProgressMessage
  | SystemMessage
  | AttachmentMessage
  | GroupedToolUseMessage
  | CollapsedReadSearchGroup

export type RenderableMessage = NormalizedMessage;

export type PartialCompactDirection = 'from' | 'up_to';

export type SystemMessageUnion =
    | SystemInformationalMessage
    | SystemAPIErrorMessage
    | SystemPermissionRetryMessage
    | SystemBridgeStatusMessage
    | SystemScheduledTaskFireMessage
    | SystemStopHookSummaryMessage
    | SystemMemorySavedMessage
    | HookResultMessage
    | SpeculationAcceptMessage
    | ToolUseSummaryMessage
    | TombstoneMessage
    | QueuedMessage
    | SystemSuccessMessage
    | AttributionSnapshotMessage
    | SystemAwaySummaryMessage
    | SystemAgentsKilledMessage
    | SystemApiMetricsMessage
    | SystemTurnDurationMessage
    | SystemCompactBoundaryMessage
    | SystemMicrocompactBoundaryMessage
    | SystemLocalCommandMessage
    | SystemThinkingMessage
    | SystemFileSnapshotMessage;

export type Message = UserMessage | AssistantMessage | SystemMessageUnion | SystemMessage | GroupedToolUseMessage | AttachmentMessage | ProgressMessage;
