/**
 * Structured input payload for the StatusLine custom command hook.
 *
 * Built by `buildStatusLineCommandInput` in StatusLine.tsx and passed to
 * `executeStatusLineCommand` (hooks.ts), which serializes it to JSON and pipes
 * it via stdin to the configured status line command.
 */
export type StatusLineCommandInput = {
    session_id: string;
    transcript_path: string;
    cwd: string;
    permission_mode?: string;
    agent_id?: string;
    agent_type?: string;
    session_name?: string;
    model: {
        id: string;
        display_name: string;
    };
    workspace: {
        current_dir: string;
        project_dir: string;
        added_dirs: string[];
    };
    version: string;
    output_style: {
        name: string;
    };
    cost: {
        total_cost_usd: number;
        /** A6：合计成本数值的口径币种（provider 价格表 currency；缺省 USD） */
        total_cost_currency?: string;
        total_duration_ms: number;
        total_api_duration_ms: number;
        total_lines_added: number;
        total_lines_removed: number;
    };
    context_window: {
        total_input_tokens: number;
        total_output_tokens: number;
        context_window_size: number;
        current_usage: {
            input_tokens: number;
            output_tokens: number;
            cache_creation_input_tokens: number;
            cache_read_input_tokens: number;
        } | null;
        used_percentage: number;
        remaining_percentage: number;
    };
    exceeds_200k_tokens: boolean;
    rate_limits: {
        five_hour?: {
            used_percentage: number;
            resets_at: string;
        };
        seven_day?: {
            used_percentage: number;
            resets_at: string;
        };
    };
    vim?: {
        mode: string;
    };
    agent?: {
        name: string;
    };
    remote?: {
        session_id: string;
    };
    worktree?: {
        name: string;
        path: string;
        branch: string;
        original_cwd: string;
        original_branch: string;
    };
};
