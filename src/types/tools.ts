import type { NormalizedMessage } from '../types/message.js';

export interface BashProgress {
    type: 'bash_progress';
    partial: boolean;
    chunk: string;
    index: number;
    done?: boolean;
    status?: string;
    exitCode?: number;
}

export interface PowerShellProgress {
    type: 'powershell_progress';
    partial: boolean;
    chunk: string;
    index: number;
    done?: boolean;
    status?: string;
    exitCode?: number;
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
    progress: number;
    total: number;
    progressMessage?: string;
}

export interface SdkWorkflowProgress {
    type: 'sdk_workflow_progress';
    status: string;
    message?: string;
    progress?: number;
    total?: number;
}

export type ToolProgressData =
    | BashProgress
    | PowerShellProgress
    | EmulatedAgentProgress
    | ShellProgress
    | WebSearchProgress
    | SkillToolProgress
    | MCPProgress
    | SdkWorkflowProgress;

export type REPLToolProgress = ToolProgressData;
export type TaskOutputProgress = ToolProgressData;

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
