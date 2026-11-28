/**
 * usage 分桶归一化：**历史数据形状**的读路径兼容。
 *
 * 背景（2026-11-28 全量核对 ~/.claude/projects）：旧版 OpenAI 兼容 adapter 会把整段
 * prompt 镜像进 cache_creation_input_tokens，存量记录形如
 *   { input_tokens: 501085, cache_creation_input_tokens: 501085,
 *     cache_read_input_tokens: 0, output_tokens: 947,
 *     cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 } }
 * 实测 4419/4419 条 creation>0 的记录全部满足 creation === input、嵌套 ephemeral 全 0；
 * 2026-11-25 之后的 1542 条记录里一条也没有 —— 当前 adapter 的
 * `inputTokens = prompt − read − creation`、且 creation 默认不探测，构造不出该形状。
 *
 * 所以这里修的是**续接/回放旧会话**的读路径（状态栏、/context、/stats、auto-compact
 * 阈值），不是活请求。不归一化会让上下文占用翻倍（1M 窗口下 501k 显示 100% 并提前触发
 * auto-compact），成本也会按 cacheWrite 单价多算一档。
 *
 * 判据刻意窄，两条都满足才算镜像残影：
 *  1. cache_creation_input_tokens 与 input_tokens **精确相等**且 > 0
 *     —— Anthropic 合法的「部分写入」（input=1k / creation=30k）不受影响；
 *  2. 嵌套 cache_creation.ephemeral_1h/5m **都为 0** —— 真实缓存写入一定落在其中
 *     一项里，全 0 说明顶层 creation 是从 input 镜像出来的历史残影。
 *
 * 若将来显式开启 `usageCacheFields.creation`（例如 `prompt_cache_write_tokens`），
 * OpenAI 路径同样不会填嵌套桶，届时需要重新评估这条判据；更稳妥的修法是在映射边界用
 * prompt_tokens 夹取（`creation = min(creation, prompt − read − input)`），不必猜。
 */

export interface UsageBucketsLike {
    input_tokens?: number | null
    output_tokens?: number | null
    cache_creation_input_tokens?: number | null
    cache_read_input_tokens?: number | null
    /** Anthropic 原生分桶：真实缓存写入一定落在其中一项 */
    cache_creation?: {
        ephemeral_1h_input_tokens?: number | null
        ephemeral_5m_input_tokens?: number | null
    } | null
}

/** 嵌套 ephemeral 桶有非零值 ⇒ 这是一次真实缓存写入，不是镜像残影 */
export function hasExplicitCacheWrite(usage: UsageBucketsLike): boolean {
    const nested = usage.cache_creation
    if (!nested) return false
    return (
        (nested.ephemeral_1h_input_tokens ?? 0) > 0 ||
        (nested.ephemeral_5m_input_tokens ?? 0) > 0
    )
}

/** 网关把 prompt 同时记进 input 与 cache_creation（精确相等且无真实写入）时返回 true */
export function isCacheCreationOverlapped(usage: UsageBucketsLike): boolean {
    const input = usage.input_tokens ?? 0
    const creation = usage.cache_creation_input_tokens ?? 0
    if (!(input > 0 && creation > 0 && creation === input)) return false
    return !hasExplicitCacheWrite(usage)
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
