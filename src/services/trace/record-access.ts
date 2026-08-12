/**
 * TraceRecord 统一访问工具
 *
 * 所有消费方（stats / reindex / export / 其他）应通过本文件访问 TraceRecord 字段，
 * 避免直接依赖嵌套路径——历史教训：traceStats / traceReindex / traceExport 曾按
 * `response?.body?.usage` 等错误路径读取，而写入格式是 `data: { body, usage, normalized_usage }`，
 * 导致统计与导出在真实数据下全部失真（见 docs/trace-analysis.md #1）。
 */

import type { TraceRecord } from './types.js'

/**
 * 提取 usage 统计（归一化优先，回退原始 usage）
 * normalized_usage 为跨 provider 归一化格式（input_tokens/output_tokens/total_tokens）
 */
export function getRecordUsage(record: TraceRecord | null | undefined): Record<string, unknown> | undefined {
  const data = record?.data
  return (data?.normalized_usage as Record<string, unknown> | undefined) ?? data?.usage
}

/**
 * 提取记录 body（请求记录 = 请求体，响应记录 = 响应体）
 */
export function getRecordBody(record: TraceRecord | null | undefined): unknown {
  return record?.data?.body
}

/**
 * 提取模型名（响应 body 的 model 字段；无则 'unknown'）
 */
export function getRecordModel(record: TraceRecord | null | undefined): string {
  const body = record?.data?.body as { model?: string } | undefined
  return body?.model ?? 'unknown'
}

/**
 * 提取 turn 编号
 */
export function getRecordTurn(record: TraceRecord | null | undefined): number | undefined {
  return record?.data?.turn
}

/**
 * 提取错误状态码（error 记录专用；TraceRecord 本身无 HTTP status 字段）
 */
export function getRecordStatusCode(record: TraceRecord | null | undefined): number | undefined {
  return record?.data?.error?.statusCode
}

/**
 * 提取请求方法（request 记录持久化的广播字段）
 */
export function getRecordMethod(record: TraceRecord | null | undefined): string {
  return record?.data?.method ?? 'POST'
}

/**
 * 提取请求路径（request 记录持久化的广播字段）
 */
export function getRecordPath(record: TraceRecord | null | undefined): string {
  return record?.data?.path ?? ''
}

/**
 * 提取 HTTP 状态码（response 记录持久化的广播字段）
 */
export function getRecordStatus(record: TraceRecord | null | undefined): number | undefined {
  return record?.data?.status
}
