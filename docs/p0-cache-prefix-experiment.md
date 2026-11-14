# P0 缓存前缀控制变量实验

本实验用于验证 OpenAI-compatible 网关的缓存字段、前缀行为、TTL 和账单口径。
它**不会**证明缓存字段等于实际费用，也不会自动启用任何 payload 缓存优化。

## 运行

```bash
set OPENAI_COMPAT_BASE_URL=https://gateway.example/v1
set OPENAI_COMPAT_API_KEY=<仅注入环境，不写入文件>
set OPENAI_COMPAT_MODEL=provider-model
set CACHE_EXPERIMENT_OUTPUT=docs/experiments/cache-prefix-run-a.json
bun run experiment:cache-prefix
```

PowerShell：

```powershell
$env:OPENAI_COMPAT_BASE_URL = 'https://gateway.example/v1'
$env:OPENAI_COMPAT_API_KEY = '<仅注入环境，不写入文件>'
$env:OPENAI_COMPAT_MODEL = 'provider-model'
$env:CACHE_EXPERIMENT_OUTPUT = 'docs/experiments/cache-prefix-run-a.json'
bun run experiment:cache-prefix
```

每次运行会生成新的 `runId`，并将其作为唯一标记嵌入长请求前缀；同一轮的 `same-request-1/2` 保持 wire body 完全相同。这样可减少不同轮次之间旧缓存污染，但不能保证 provider 一定将该前缀视为冷缓存。

## 实验顺序

一次运行包含以下控制变量：

| case | 变化 | 目的 |
|---|---|---|
| `same-request-1` | 基准请求第一次发送 | 建立基线/可能触发写入 |
| `same-request-2` | wire body 完全相同 | 观察重复请求是否稳定命中 |
| `append-only` | 在长请求尾部追加消息 | 观察只追加是否保持前缀命中 |
| `prefix-early-change` | 修改长 user 内容开头的稳定片段 | 观察早段变化后的缓存字段 |
| `prefix-late-change` | 只修改长 user 内容末尾片段 | 与早段修改对照，观察缓存块/前缀边界 |
| `system-changed` | 只修改 system 消息 | 观察 system 改变是否影响缓存字段 |
| `tools-changed` | 只修改 tools 描述 | 观察 tools 改变是否影响缓存字段 |

每个 case 使用 `stream: false`。输入包含约 2.6 万字符的可重复长文本，模型只需回复 `OK`；不要将 token 数或命中变化预先视为费用结论。

脚本只保存：`runId`、请求摘要 hash、状态码、耗时、数值 usage 字段、错误信息长度/hash；不会保存 API key、Authorization、prompt 或原始响应错误文本。

## 用户提供的 DeepSeek Flash 估算费率

以下费率由用户提供，本文按“人民币/百万 token”解释，尚未独立核验官方价格表：

| 时段 | 未缓存输入 | 输出 | 缓存读取 | 缓存写入 |
|---|---:|---:|---:|---|
| 峰时 | ¥0.50/M | ¥2.00/M | ¥0.01/M | 未提供，估算不含 |
| 谷时 | ¥0.25/M | ¥1.00/M | ¥0.005/M | 未提供，估算不含 |

估算公式：`(miss × input_rate + hit × cache_read_rate + completion × output_rate) / 1,000,000`。只有 `prompt_tokens = hit + miss` 且输入/输出用量字段完整时才计算；字段缺失或不一致时结果为 `null`。脚本同时保留原始 `usage.credit`，但不把它混入估算或当作确认账单。

离线重算已有脱敏结果（不发请求）：

```bash
bun run experiment:cache-prefix --reprice-cache-results docs/cache/cache-prefix-run-c1.json docs/cache/cache-prefix-run-c2.json docs/cache/cache-prefix-run-c3.json
```

新实验可设置 `CACHE_EXPERIMENT_PERIOD=peak`（默认）或 `offPeak`。输出中的 `estimatedCost` 为按该配置费率计算的人民币估算，不是 provider 实际扣费；`cacheWriteCostIncluded=false` 表示缓存写入费率未提供且未计入。

## 本地结果的阶段性观察（2026-11-13，脱敏汇总）


检查 `docs/cache/cache-prefix-run-c1.json`、`cache-prefix-run-c2.json` 与 `cache-prefix-run-c3.json`：三轮均为同一网关/model，7 个 case 全部 HTTP 200，无 parse/network error。每轮使用不同 `runId`；prompt 约 25.5K–26.9K tokens。三轮都返回 `credit` 数值：高 cache-read 组为 `0.02`，仅 256 cached tokens 的组为 `0.79`–`0.83`；同时 21/21 个响应满足 `prompt_tokens = prompt_cache_hit_tokens + prompt_cache_miss_tokens`。`credit` 与缓存字段在这批请求中呈强且重复的相关性；但公开资料中未找到该网关对 `credit` 的权威定义，且每轮缺少 provider 账单/余额前后差记录，以下仍按“provider response 报告的 credit 数值”而非确认的货币金额处理。

| case | c1 | c2 | c3 |
|---|---:|---:|---:|
| `same-request-1` cached / credit | 256 / 0.83 | 256 / 0.83 | 256 / 0.79 |
| `same-request-2` cached / credit | 26,752 / 0.02 | 26,752 / 0.02 | 25,344 / 0.02 |
| `append-only` cached / credit | 26,752 / 0.02 | 26,752 / 0.02 | 25,344 / 0.02 |
| `prefix-early-change` cached / credit | 256 / 0.83 | 256 / 0.83 | 256 / 0.79 |
| `prefix-late-change` cached / credit | 26,752 / 0.02 | 26,752 / 0.02 | 25,344 / 0.02 |
| `system-changed` cached / credit | 256 / 0.83 | 256 / 0.83 | 256 / 0.79 |
| `tools-changed` cached / credit | 256 / 0.83 | 256 / 0.83 | 256 / 0.79 |

这是与长前缀复用相一致的可重复 usage 模式：同请求重复、只追加和只改末段保留高 cached-token 数；早段、system 或 tools 变化后回到 256。`credit` 也在三轮中与这些 case 分组一致，且即使 completion tokens 有 2/8 的变化，credit 分组仍保持相同；这进一步支持它与命中或计费有关，但未确认其单位、舍入、是否为实际扣费或是否含其它因素，因此只能说存在强相关的 provider-reported 字段，不能声称已完成账单核验。`same-request-1` 每轮仍有 256，说明“唯一 runId”并未建立完全冷缓存，可能存在公共前缀/固定缓存块；不能把它当作零命中基线。旧 A/B 短请求实验也观察到固定缓存 token 数，因此不把 256 解释成某个已确认的缓存块大小。

c1–c3 的用户费率重算显示，same-request-1→same-request-2 的配对估算差额分别为：峰时约 ¥0.01229–¥0.01300，谷时约 ¥0.00615–¥0.00650；prefix-early-change→prefix-late-change 的差额相近。按每组算例可支持“给定费率假设下命中较多时估算 token 成本更低”，但这仍是价格表驱动的估算，不是账单核验，也未纳入未提供的缓存写入费率、任何网关倍率/折扣、舍入或其它费用。

下一步不要继续重复相同长请求以堆叠样本；先获取这些请求对应的逐请求费用/usage 账单，并记录 session/网关实例。随后分别做跨 session、不同 worker 和延迟重复（1/5/15 分钟）的对照。成本可接受且可获得账单前，暂停更多 25K-token 请求；P1/P2/P3 仍不启动。

## 必须重复的运行维度

同一份结果不足以确认 TTL 或 session affinity，至少保存以下独立结果文件：

- 同一 CLI/session、同一网关实例：立即重复一次。
- 间隔 1 分钟、5 分钟、15 分钟重复，记录时间间隔与网关实例信息（若能取得）。
- 新 CLI session、同一网关入口。
- 不同网关实例或不同 worker（如果网关支持固定路由/实例标识）。
- 仅改变 model、system、tools 的单变量实验；不要同时改变多个字段。

不要把完整请求、响应、请求头或账单截图提交到仓库；如需共享，先脱敏并只保留摘要字段。

## 结果记录模板

| run | 时间 | session/实例 | same-1 hit | same-2 hit | append hit | system hit | tools hit | creation | 费用/账单引用 | 结论 |
|---|---|---|---:|---:|---:|---:|---:|---:|---|---|
| A |  |  |  |  |  |  |  |  |  |  |
| B |  |  |  |  |  |  |  |  |  |  |

同时记录每个 case 的：`status`、`requestHash`、`prompt_tokens`、provider cache read/miss/creation 字段、`elapsedMs`、是否出现 parse/network error。

## 判定规则

- 只能确认“provider 报告了某个 usage 字段”，不能把 `hit` 直接写成“已节省费用”。
- 只有重复请求在多个时间/会话/实例维度稳定变化，才可提出缓存规则假设。
- 只有 provider usage 与费用明细逐请求对账后，才能确认计费收益。
- 如果 hit/miss 字段或费用口径不稳定，保持当前观测模式，暂缓 P1 前缀锁定、P2 压缩恢复缓存和 P3 成本决策。
