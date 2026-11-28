# 非流式路径实测样本（A2 闭环）

`deepseek__nonstream_smoke.json` 是 2026-11-28 用 `bun run probe:nonstreaming --provider deepseek --yes`
采到的一条**真实、非流式**请求记录，用来关闭计划文档 §10 A2 的「非流式样本仍未实测」。

## 这条样本证明了什么

| 断言 | 证据 |
|---|---|
| 非流式路径确实产出 E0 观测 | `cacheObservation.usages[0].source === "non-stream"` |
| trace 在非流式下也录制 wire | `trace.requestRecords = 1` / `responseRecords = 1`，请求体 `stream: false` |
| E0 与 E1 是同一条请求 | `obsRequestHash === wireHash`（**64 位全等**，不只是前 8 位） |
| 观测不改变请求 | wire body 只有 `model/messages/stream/max_tokens`，没有额外注入字段 |
| 观测不落密钥 | trace headers 已脱敏（`authorization: Bearer sk-tE...***`），fixture 只有摘要 |

## 这条样本**不**证明什么

缓存命中规则、TTL、跨实例共享、计费口径。它只是一条请求的字段与对齐事实（E0/E1/E2），
不是缓存因果证据（E3）。

## 顺带发现：非流式与流式的 usage 字段形状不同

同一条 `deepseek-v4.1-flash` 的非流式响应，usage 是：

```json
"usage": {
  "prompt_tokens": 37,
  "completion_tokens": 14,
  "total_tokens": 51,
  "prompt_tokens_details": { "cached_tokens": 0 },
  "completion_tokens_details": { "reasoning_tokens": 12 }
}
```

而流式样本（计划文档 §4.9.1、164 条）报的是 DeepSeek 系的
`prompt_cache_hit_tokens` / `prompt_cache_miss_tokens` / `prompt_cache_write_tokens`。

两条结论：

1. **read 侧有覆盖**：`DEFAULT_USAGE_CACHE_FIELDS` 探测 `prompt_tokens_details.cached_tokens`，
   所以非流式也能拿到 hit（本例为 0）。
2. **miss 侧在非流式不可得**：没有对应字段，`reportedMissTokens` 为 `null`；
   adapter 的 `inputTokens` 是「prompt − hit − creation」的**推算值**，不能当服务端 miss 用。
   这与计划文档 §3.1「miss 不可配置」的限制一致，现在有了真实样本。

## 为什么只有一条

重复采样不产生新信息：同模型、同 prompt 结构下第二次请求只会给出另一组 usage 数值，
既不解释命中规则（那是网关侧日志的事），也不改变判定。图片梯度采样已经踩过同类教训
（见 `../provider-errors/README.md`：1/2/10/50/150 张文案逐字相同）。

## 复现

```bash
bun run probe:nonstreaming                      # dry-run：只打印计划
bun run probe:nonstreaming --provider deepseek --yes   # 发一条（约 51 tokens，~$1e-5）
```

离线回归（不联网、不花钱）：`bun run vitest run tests/scripts/probe-nonstreaming.test.ts`，
8 例，覆盖接受响应 / 同血缘第二次请求的前缀比较 / 上游 400 / 网络失败 / dry-run 计划 / 报告格式。
