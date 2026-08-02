/**
 * Identifies the origin of a query for analytics, caching, compaction gating,
 * and retry policy. Prefix-matching is used throughout (e.g.
 * 'repl_main_thread:outputStyle:custom'), so this is intentionally a broad
 * string type rather than a closed literal union.
 */
export type QuerySource = string;
