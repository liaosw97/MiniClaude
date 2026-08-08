import type { NormalizedMessage } from '../types/message.js';

export interface BashProgress {
    type: 'bash_progress';
    partial: boolean;
    chunk: string;
    index: number;
    done?: boolean;
    status?: string;
    exitCode?: number;
    elapsedTimeSeconds?: number;
    totalLines?: number;
    taskId?: string;
    fullOutput?: string;
    output?: string;
    totalBytes?: number;
    timeoutMs?: number;
}

export interface PowerShellProgress {
    type: 'powershell_progress';
    partial: boolean;
    chunk: string;
    index: number;
    done?: boolean;
    status?: string;
    exitCode?: number;
    elapsedTimeSeconds?: number;
    totalLines?: number;
    taskId?: string;
    fullOutput?: string;
    output?: string;
    totalBytes?: number;
    timeoutMs?: number;
}

export interface EmulatedAgentProgress {
    type: 'agent_progress' | 'skill_progress';
    message: NormalizedMessage;
    prompt: string;
    agentId: string;
    meta?: unknown;
}

export interface ShellProgress {
    type: 'shell_progress';
    partial: boolean;
    chunk: string;
    index: number;
    done?: boolean;
    status?: string;
    exitCode?: number;
}

export interface WebSearchProgress {
    type: 'query_update' | 'search_results_received';
    query: string;
    resultCount?: number;
}

export interface SkillToolProgress extends EmulatedAgentProgress {
    type: 'skill_progress';
}

export interface MCPProgress {
    type: 'mcp_progress';
    status: 'started' | 'completed' | 'failed' | 'progress';
    serverName: string;
    toolName: string;
    progress?: number;
    total?: number;
    progressMessage?: string;
    elapsedTimeMs?: number;
}

export interface SdkWorkflowProgress {
    type: 'sdk_workflow_progress';
    status: string;
    message?: string;
    progress?: number;    total?: number;
}

/**
 * REPL (interactive shell) call progress. The REPLTool itself was removed
 * (ant-only, audit P0-B) — this type only feeds the transcript hint UI in
 * CollapsedReadSearchContent; no runtime code emits it.
 */
export interface REPLToolProgress {
    type: 'repl_tool_call';
    phase: 'start' | 'end';
    toolInput: Record<string, unknown>;
    toolName: string;
}

export interface TaskWaitingProgress {
    type: 'waiting_for_task';
    taskDescription: string;
    taskType: string;
}

export type ToolProgressData =
    | BashProgress
    | PowerShellProgress
    | EmulatedAgentProgress
    | ShellProgress
    | WebSearchProgress
    | SkillToolProgress
    | MCPProgress
    | SdkWorkflowProgress
    | TaskWaitingProgress
    | REPLToolProgress;

export type TaskOutputProgress = ToolProgressData;

export type AgentToolProgress = ToolProgressData & {
    message?: NormalizedMessage;
    prompt?: string;
    agentId?: string;
};

export type AgentProgress = EmulatedAgentProgress;

export interface ShellProgressResult {
    partial: boolean;
    chunk: string;
    index: number;
    status?: string;
    exitCode?: number;
}

export interface ShellResult {
    output: string;
    exitCode: number;
}
