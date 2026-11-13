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
