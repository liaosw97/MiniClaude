import { describe, it, expect } from 'vitest'
import {
    hasExplicitCacheWrite,
    isCacheCreationOverlapped,
    normalizeUsageBuckets,
    promptTokensOf,
    totalTokensOf,
} from '../../src/utils/usageBuckets'

describe('isCacheCreationOverlapped', () => {
    it('Anthropic 正常分桶（input 与 creation 不等）→ false', () => {
        expect(
            isCacheCreationOverlapped({
                input_tokens: 1_000,
                cache_creation_input_tokens: 30_000,
                cache_read_input_tokens: 200_000,
            }),
        ).toBe(false)
    })

    it('网关双写（creation 精确等于 input）→ true', () => {
        expect(
            isCacheCreationOverlapped({
                input_tokens: 501_085,
                cache_creation_input_tokens: 501_085,
                cache_read_input_tokens: 0,
            }),
        ).toBe(true)
    })

    it('creation 大于 input（部分写入语义）→ false，不误伤', () => {
        expect(
            isCacheCreationOverlapped({
                input_tokens: 1_000,
                cache_creation_input_tokens: 30_000,
            }),
        ).toBe(false)
    })

    it('input 为 0 → false（纯缓存命中场景）', () => {
        expect(
            isCacheCreationOverlapped({
                input_tokens: 0,
                cache_creation_input_tokens: 0,
                cache_read_input_tokens: 200_000,
            }),
        ).toBe(false)
    })

    it('字段缺失 → false', () => {
        expect(isCacheCreationOverlapped({})).toBe(false)
    })

    // —— 反向：真实缓存写入不得被抹掉 ——
    // Anthropic 允许「未命中数恰好等于写入数」（例 input=1000 / creation=1000 /
    // read=0）。这种合法分桶不会填镜像残影，而是落在嵌套 ephemeral 桶里。
    it('input === creation 但嵌套 ephemeral 非 0 → false（真实写入，不误伤）', () => {
        expect(
            isCacheCreationOverlapped({
                input_tokens: 1_000,
                cache_creation_input_tokens: 1_000,
                cache_read_input_tokens: 0,
                cache_creation: { ephemeral_1h_input_tokens: 1_000, ephemeral_5m_input_tokens: 0 },
            }),
        ).toBe(false)
    })

    it('input === creation 且嵌套 ephemeral 全 0 → true（镜像残影）', () => {
        expect(
            isCacheCreationOverlapped({
                input_tokens: 1_000,
                cache_creation_input_tokens: 1_000,
                cache_read_input_tokens: 0,
                cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 0 },
            }),
        ).toBe(true)
    })

    it('嵌套 cache_creation 缺失但相等 → true（保留对历史样本的修复）', () => {
        expect(
            isCacheCreationOverlapped({
                input_tokens: 1_000,
                cache_creation_input_tokens: 1_000,
            }),
        ).toBe(true)
    })
})

describe('hasExplicitCacheWrite', () => {
    it('任一项非 0 → true', () => {
        expect(
            hasExplicitCacheWrite({
                cache_creation: { ephemeral_1h_input_tokens: 0, ephemeral_5m_input_tokens: 5 },
            }),
        ).toBe(true)
    })

    it('两桶全 0 / 缺失 / null → false', () => {
        expect(hasExplicitCacheWrite({ cache_creation: {} })).toBe(false)
        expect(hasExplicitCacheWrite({})).toBe(false)
        expect(hasExplicitCacheWrite({ cache_creation: null })).toBe(false)
        expect(
            hasExplicitCacheWrite({
                cache_creation: { ephemeral_1h_input_tokens: null, ephemeral_5m_input_tokens: null },
            }),
        ).toBe(false)
    })
})

describe('promptTokensOf', () => {
    it('Anthropic 正常分桶 → 三者相加', () => {
        expect(
            promptTokensOf({
                input_tokens: 1_000,
                cache_creation_input_tokens: 30_000,
                cache_read_input_tokens: 200_000,
            }),
        ).toBe(231_000)
    })

    it('网关双写 → 只算一遍（不再翻倍）', () => {
        expect(
            promptTokensOf({
                input_tokens: 501_085,
                cache_creation_input_tokens: 501_085,
                cache_read_input_tokens: 0,
                output_tokens: 947,
            }),
        ).toBe(501_085)
    })

    it('双写 + 有缓存命中 → input + cacheRead', () => {
        expect(
            promptTokensOf({
                input_tokens: 186,
                cache_creation_input_tokens: 186,
                cache_read_input_tokens: 498_800,
            }),
        ).toBe(498_986)
    })

    it('全零 → 0', () => {
        expect(promptTokensOf({ input_tokens: 0, output_tokens: 0 })).toBe(0)
    })
})

describe('totalTokensOf', () => {
    it('= prompt + output', () => {
        expect(
            totalTokensOf({
                input_tokens: 501_085,
                cache_creation_input_tokens: 501_085,
                cache_read_input_tokens: 0,
                output_tokens: 947,
            }),
        ).toBe(502_032)
    })

    it('null 桶按 0 处理，不产生 NaN', () => {
        expect(
            totalTokensOf({
                input_tokens: null,
                cache_creation_input_tokens: null,
                cache_read_input_tokens: null,
                output_tokens: null,
            }),
        ).toBe(0)
    })
})

describe('normalizeUsageBuckets', () => {
    it('双写时把 cache_creation 归零', () => {
        expect(
            normalizeUsageBuckets({
                input_tokens: 501_085,
                cache_creation_input_tokens: 501_085,
                cache_read_input_tokens: 0,
                output_tokens: 947,
            }),
        ).toEqual({
            input_tokens: 501_085,
            cache_creation_input_tokens: 0,
            cache_read_input_tokens: 0,
            output_tokens: 947,
        })
    })

    it('不修改入参（纯函数）', () => {
        const usage = {
            input_tokens: 100,
            cache_creation_input_tokens: 100,
            cache_read_input_tokens: 0,
        }
        normalizeUsageBuckets(usage)
        expect(usage.cache_creation_input_tokens).toBe(100)
    })

    it('无重叠时原样返回（同一引用，避免无谓分配）', () => {
        const usage = { input_tokens: 1_000, cache_creation_input_tokens: 30_000 }
        expect(normalizeUsageBuckets(usage)).toBe(usage)
    })
})
