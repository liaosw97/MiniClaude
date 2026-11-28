/**
 * 统一的 usage 分桶归一化。
 *
 * 背景（实测于 2026-11-28）：部分 OpenAI 兼容网关会把整段 prompt 同时写进
 * input_tokens 与 cache_creation_input_tokens，例如：
 *   { input_tokens: 501085, cache_creation_input_tokens: 501085,
 *     cache_read_input_tokens: 0, output_tokens: 947 }
 * 而仓库多处按 input + cache_creation + cache_read 求和，会把同一批 token
 * 算两遍：上下文占用率虚高 2 倍（1M 窗口下 501k 显示为 100% 并提前触发
 * auto-compact），成本还会按 cacheWrite 单价多收一档。
 *
 * 去重规则刻意保守：只有当 cache_creation 与 input 精确相等且都大于 0 时，
 * 才认为 creation 是 input 的重复投影。Anthropic 合法的「部分写入」场景
 * （如 input=1k / creation=30k）不受影响。
 */

export interface UsageBucketsLike {
    input_tokens?: number | null
    output_tokens?: number | null
    cache_creation_input_tokens?: number | null
    cache_read_input_tokens?: number | null
}

/** 网关把 prompt 同时记进 input 与 cache_creation（精确相等）时返回 true */
export function isCacheCreationOverlapped(usage: UsageBucketsLike): boolean {
    const input = usage.input_tokens ?? 0
    const creation = usage.cache_creation_input_tokens ?? 0
    return input > 0 && creation > 0 && creation === input
}

/**
 * 返回去过重的 usage 副本；无重叠时原样返回（保持引用，避免无谓分配）。
 * 去重只把 cache_creation_input_tokens 归零，input 保留为完整 prompt 的
 * 未命中部分，保证 promptTokensOf() 不再双算。
 */
export function normalizeUsageBuckets<T extends UsageBucketsLike>(usage: T): T {
    if (!isCacheCreationOverlapped(usage)) return usage
    return { ...usage, cache_creation_input_tokens: 0 }
}

/** prompt 侧总量（不含 output）：input + cacheRead + 去重后的 cacheCreation */
export function promptTokensOf(usage: UsageBucketsLike): number {
    const input = usage.input_tokens ?? 0
    const read = usage.cache_read_input_tokens ?? 0
    const creation = isCacheCreationOverlapped(usage)
        ? 0
        : (usage.cache_creation_input_tokens ?? 0)
    return input + read + creation
}

/** 该次请求的全部 token：prompt + output */
export function totalTokensOf(usage: UsageBucketsLike): number {
    return promptTokensOf(usage) + (usage.output_tokens ?? 0)
}
