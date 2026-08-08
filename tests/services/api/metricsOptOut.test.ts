// tests/services/api/metricsOptOut.test.ts
import { describe, it, expect } from 'vitest'
import { checkMetricsEnabled } from '../../../src/services/api/metricsOptOut'

describe('metricsOptOut (stub)', () => {
  it('checkMetricsEnabled 返回 MetricsStatus 结构（enabled/hasError）', async () => {
    const status = await checkMetricsEnabled()
    expect(status).toEqual({ enabled: true, hasError: false })
    // 消费方（bigqueryExporter）访问 .enabled —— 结构契约必须保持
    expect(typeof status.enabled).toBe('boolean')
    expect(typeof status.hasError).toBe('boolean')
  })
})
