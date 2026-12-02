# OpenAI 兼容路线的前缀缓存优化 + 原生缺陷修补方案

> 日期：2026-11-01（最近修订：2026-11-29）
> 当前阶段：P0 请求摘要、会话级前缀比较、usage 观测、离线分析器已实现并有回归用例；媒体超限 strip-retry 与 PTL 恢复已补 queryLoop 端到端用例（§6.1/§6.4）；**账单核对（A1/E3）已闭环**（2026-11-23）；**非流式实测（A2）已闭环**（2026-11-28）；**P-A `len` 长度分档已落地并通过全量验证**（2026-11-29）。剩缓存命中规则本身（网关侧缓存/路由日志）未验证。P-B/P-C 须另行评审
> 范围：OpenAI-compatible adapter 观测、离线日志分析、缓存实验记录及相关测试

**修订记录**

| 日期 | 变更 |
|---|---|
| 2026-11-29 | **P-A `len` 长度分档验完**（**代码 + 验证均完成**）：`bun run typecheck` 0 错误，`bun run vitest run` 2357 passed / 3 skipped。验证过程抓到一个真实缺陷并修掉：`resolvePricingRates` 在长度档生效时把缺省的 hit/write **回落到 base**，导致「miss 用档位价、hit 用 base 价」，与 `types.ts#PricingLengthTier` 的声明和 `modelCost.ts#lengthTierKey` 的等价判定互相打架；现改为缺省值一律跟**生效的那一档**走（hit = 本档 miss、write = 0），并补 `pricing-tiers.test.ts` 单元回归。详见「验证结果」小节 |
| 2026-11-29 | **P-A `len` 长度分档落地**（**代码完成、验证待跑**）：`AdapterPricing.lengthTiers`（`aboveTokens` + 四档单价），`parseBillingExpr` 识别 `len <= N ? A : B`（只认常规价在前的方向），`parseSnapshot`/`narrowPricing` 校验，`getModelCosts` 用 `promptTokensOf` 的 prompt 总量选档；分时与长度两维正交。`pricing:verify` 改用账单自己的 `prompt_tokens` 选档，所以档位判错直接变 `mismatch`。回归：`billing-expr` / `pricing-tiers` / `registry-pricing` / `pricing-snapshot` / `modelCost.pricing` / `gateway-pricing`（边界 272000 与 272001 + 去掉档位即 mismatch）。§7.1 新增「长度档」小节 |
| 2026-11-28 | **待办章节重整**：新增「后续待办与优先级」作为唯一待办清单（状态速览 / 需要拍板 D1-D2 / 建议顺序 P-A `len` 分档 · P-B 压缩 A/B · P-C stub 落点清理 / 可选 / 明确不做）。同时把 §11 的「不做」行修正为只列 pruner（reactive compact 已删、provider 错误分类已实现）|
| 2026-11-28 | **非流式路径实测闭环（A2）**：新增 `bun run probe:nonstreaming`，走真实 adapter + trace 发一条极短非流式请求，E0 `requestHash` 与 E1 `wireHash` **64 位全等**；同时测到非流式 usage 只有 `prompt_tokens_details.cached_tokens`（无 `prompt_cache_miss/write_tokens`）→ 流式/非流式字段形状不同（§4.9.3）。样本 `tests/fixtures/nonstreaming/`，离线回归 `tests/scripts/probe-nonstreaming.test.ts`（8 例）|
| 2026-11-28 | **`reactiveCompact` 整条删除**：`REACTIVE_COMPACT` 从不在 `fullExperimentalFeatures` 里，`query.ts`/`compact.ts` 的 `reactiveCompact?.x` 是恒 false 的假门控。删除后 PTL 只剩“无门控扣留 + 一次 `tryCompactForOverflow`”，状态机 reason 改名 `overflow_compact_retry`（§6.1）。同时新增 queryLoop 端到端用例（PTL 与媒体恢复逐分支，`tests/query/queryLoop.recovery.test.ts`），填掉 §6.4 的遗留缺口 |
| 2026-11-23 | 价格表支持分时（峰谷）档位：`pricing.tiers[]` + `pricing.timezone`（IANA），窗口 `[from,to)` 支持跨天，命中则三项单价乘 multiplier；非法档位/时区告警并丢弃。§4.10 的 peak 翻倍不再只能手改 |
| 2026-11-23 | **A1 闭环（E3）**：网关 `GET /api/log/token` 提供逐请求账单（`quota`/`raw_cost`/`cache_tokens`/价格字段）。100 条样本公式复算零误差，命中:未命中 = **1:50**，500000 quota = $1，offpeak 倍率 0.125；新增 `bun run billing:gateway` 与 fixture 回归。同时更正 `credit`：它不是货币（≈ raw_cost/30400 ≈ $0.0077），早先「1:30」推断作废，且费率数字的币种是 USD 不是 ¥ |
| 2026-11-23 | `context_length_x2` 实测：2.0M 估算 token 被拒（`400` + 「exceeds the model limit」/「超过了模型上限」）。该句式原本不在归一化表内 → **真实超长不触发压缩**；已补匹配器，§6.4 PTL 正向样本闭环。窗口边界收敛为 896k 接受 / 2.0M 拒绝 |
| 2026-11-23 | 图片梯度实测（1/2/10/50/150 张）：1 张即 `400`，各档文案逐字相同 ⇒ 模型**能力**不接受媒体，不是尺寸/数量超限。§6.2 据此定下「图片拒绝不得归入 `media_size`」并把结论写进 fixture 驱动回归 |
| 2026-11-23 | 分类器落地：新增 `src/services/api/protocol/error-classify.ts`（只认机器可读 `code` + 已确认文案）；`isMediaSizeError` 改为委托它；shim 现在把上游 `code` 保留进 Anthropic 错误信封，修掉 `403 model_not_allowed` 被当成凭据问题引导 `/login` 的错向 |
| 2026-11-23 | 媒体超限恢复落地：新增 `src/query/mediaRecovery.ts`（strip-retry，不依赖 ant-only `REACTIVE_COMPACT` 门控），§6.1 缺口 1/4 关闭 |
| 2026-11-23 | 新增 provider 错误样本探针 `scripts/probe-provider-errors.ts`（默认 dry-run，产物写 `tests/fixtures/provider-errors/`，正文与密钥不落盘），§6.2 行动项可执行 |
| 2026-11-23 | 首次采样：捕获 keketoken 的 `403 access_denied / model_not_allowed`（中文 message）；修正探针 preflight——原按状态码判会把「模型权限」误当鉴权失败并停掉采集；§6.2 补「不按状态码、不按英文措辞」两条设计约束 |
| 2026-11-23 | 采样第二轮结果：1.0M 估算 token **被接受**（`prompt_tokens=896037`），150 张图返回通用 `400`「内容不接受」而非媒体尺寸错误；据此新增单图基线 + 图片数梯度 + 两倍窗口三个场景；由 `credit` 三样本得出 hit/miss ≈ 1:30（与 §4.10 费率表 1:50 不符），记入 §4.10 |
| 2026-11-21 | 落地 `adapterConfig.pricing`（每百万 token、provider/per-model 两级）并接入 cost-tracker，成本显示币种跟随配置；§7.1 从“未实现字段”改为实际 schema |
| 2026-11-21 | 新增 E1 对齐器（`align-cache-obs-trace`）与 `trace repair`；实测 164/164 请求 hash 与 usage 双侧一致，2026-11-10 trace 的 turn=38/39 配对缺口定位为写入交错并修复 |
| 2026-11-21 | 恢复会话级前缀比较（按会话+agent 血缘隔离，见 §4.2/§4.3）；重写 §6.1（413 已有 `tryCompactForOverflow` 兜底，原“任何 413 直接终止”判断作废）；删除已过期的 `tsc` 1953 错误约束与已修复的 `reasoningEffortMap` 风险；附录 B 行号改为符号锚点并新增文档锚点测试 |
| 2026-11-23 | 新增「价目快照」链路：`bun run pricing:sync` 从 `/api/pricing` + `/api/ratio_config` + 逐请求账单生成快照，`getModelCosts` 优先读快照、`settings.pricing` 降为兜底（方案见 `docs/2026-11-23-gateway-pricing-design.md`）；§7.1 补价目来源链与 `unit` 口径 |

---

## 目录

1. [摘要](#1-摘要)
2. [背景：OpenAI 兼容路线与 Anthropic 的差异](#2-背景openai-兼容路线与-anthropic-的差异)
3. [现状盘点](#3-现状盘点)
4. [P0：可观测与实验记录](#4-p0可观测与实验记录)
5. [后续候选：前缀稳定性](#5-后续候选前缀稳定性)
6. [后续议题：超限恢复与压缩](#6-后续议题超限恢复与压缩)
7. [后续候选：成本评估](#7-后续候选成本评估)
8. [Plan B：网关问题的应对](#8-plan-b网关问题的应对)
9. [风险登记册](#9-风险登记册)
10. [验收状态](#10-验收状态)
11. [当前阶段范围与非目标](#11-当前阶段范围与非目标)
12. [当前交付物与维护范围](#12-当前交付物与维护范围)
13. [附录 A：原生缺陷修复三步法](#附录-a原生缺陷修复三步法)
14. [附录 B：关键代码位置索引](#附录-b关键代码位置索引)
15. [后续待办与优先级](#后续待办与优先级2026-11-28-起)

---

## 1. 摘要

本方案处理两个互相独立但共用同一条链路的议题：

| 议题 | 性质 | 结论 |
|---|---|---|
| **A. OpenAI 路线缓存行为验证** | 观测/实验 | P0 记录 SDK 调用前的 adapter 请求对象和服务端 usage；缓存语义由目标网关实测确认，不预设命中规则 |
| **B. 原生缺陷修复** | 后续独立议题 | reactive compact / provider 错误识别 / pruner 不在本阶段实现，需另行设计和评审 |

### 核心判断

1. **OpenAI 路线不发送 Anthropic `cache_control` 断点**：`openai-adapter.ts` 的能力声明未包含该字段。缓存匹配粒度、TTL、跨实例共享和计费口径由具体网关/模型决定，必须实测。
2. **前缀稳定性只能证明“客户端发出的内容是否稳定”**：比较对象是 adapter 请求对象（证据等级 E0）；等价的 wire 事实来自 trace 录制层（E1）。比较严格限定在同一会话血缘（会话+agent）内，血缘键不等同 provider 的缓存 key，因此“前缀未变”不推出“缓存命中”，“前缀变了”也不推出“必然 miss”。
3. **压缩是否影响缓存取决于服务端实现**：只有目标网关证据支持特定缓存假设后，才能评估压缩策略。
4. **usage 字段不足以单独证明成本或缓存语义**：区分服务端上报字段与 adapter 推算值，并对照网关账单验证口径。

### 证据等级（全文统一口径）

| 等级 | 含义 | 本项目来源 | 能证明什么 |
|---|---|---|---|
| **E0** | 客户端 adapter 在调用 SDK 前构造的请求对象 | `cache-obs` 摘要 + `getCacheObservationReport()` | 客户端转换结果、消息前缀在进程内是否稳定 |
| **E1** | 客户端真实发出的 HTTP body（含 headers 脱敏） | trace 录制层（`--trace`） | 同 E0，且排除 SDK 序列化差异 |
| **E2** | provider 返回的 usage 字段 | `cache-obs usage` 摘要 / trace `normalized_usage` | 网关**上报**了哪些字段及其数值 |
| **E3** | 网关账单 / 服务端缓存与路由日志 | 尚未取得 | 计费口径、命中规则、TTL、跨实例行为 |

本文所有“不证明缓存机制/费用”的限定都指：E0–E2 不能替代 E3。

### 核心前提（待验证）

OpenAI-compatible 只描述请求协议，不保证缓存粒度、缓存 TTL、跨实例共享或计费口径。客户端观测只记录 adapter 请求对象和 provider 返回的 usage；它不证明 SDK 实际序列化的 HTTP body，也不证明 provider 的缓存机制或费用。没有账单或服务端证据前，不实施依赖特定缓存规则的压缩盈亏决策。

### 执行建议

P0 的 adapter 请求对象观测、会话级前缀比较、usage 记录、离线分析器和账单核对（A1）已完成。命中计费口径由网关逐请求账单确认（命中 : 未命中 = 1 : 50，见 §4.10）；但**命中判定发生在哪一层、TTL 与跨实例行为仍无网关侧证据**，因此不以重复长请求堆样本，也不据此启动前缀改写或压缩决策。P1/P2/P3 不承诺收益，须另行评审。

---

## 2. 背景：OpenAI 兼容路线与 Anthropic 的差异

### 2.1 协议能力矩阵

`src/services/api/protocol/anthropic-adapter.ts#supports`：

```ts
supports(feature: ProtocolFeature, _model?: string): boolean {
    return true;   // 全开
}
```

`src/services/api/protocol/openai-adapter.ts#defaultTrue`：

```ts
const defaultTrue: ProtocolFeature[] = ['streaming', 'parallel_tool_use', 'structured_output']
return defaultTrue.includes(feature)   // cache_control / tool_search 不在其中 → false
```

| 能力 | Anthropic 协议 | OpenAI 兼容协议 |
|---|---|---|
| `cache_control` 断点 | ✅ | ❌ 客户端未发送该 Anthropic 字段；自动缓存实现需实测 |
| `tool_search` / `defer_loading` | ✅ | ❌ 客户端不发送该 Anthropic 字段；服务端工具缓存/计费需实测 |
| `beta_headers` | ✅ | ❌ |
| `thinking` | ✅ | ✅（映射为 `reasoning_effort`）|
| `parallel_tool_use` | ✅ | ✅ |

`src/commands/provider/provider.tsx` 的 provider 提示语对此有明示：

> 注意: {provider} 不支持 Anthropic 专有功能（thinking/cache_control/beta_headers），相关功能已静默禁用。

### 2.2 待验证的服务端行为

OpenAI-compatible 客户端不会发送 Anthropic `cache_control` / `defer_loading` 等控制字段；但不能仅由此推出工具 schema 一定每轮全量计费，或任意内容变化都会使后缀缓存失效。需通过最终请求快照、provider usage 和账单验证具体行为后，再选择优化杠杆。工具 schema 稳定性可作为观测维度，但不得先验认定其必然改变命中或成本。

**注意：**能力矩阵只说明客户端是否发送 Anthropic 专有字段，不据此推断服务端缓存实现。

### 2.3 与 deepseek-harness 的对照（仅作背景，缓存结论不作依据）

下表中有关缓存策略、成本估算和压缩行为的比较尚未在本项目目标网关上验证，不能用于推出缓存语义或本方案的实施结论。代码移植可行性也应在确有复用需求时另行评估。

| 维度 | MiniClaude（本方案关注点） | deepseek-harness |
|---|---|---|
| 缓存行为与计费 | 目标网关待实测 | 需查阅其实现与服务端口径 |
| 压缩对缓存/成本的影响 | 待实测 | 不在本方案范围内评估 |
| 413 自救 | PTL 已有 `tryCompactForOverflow` 兜底；媒体超限已单独实现 strip-retry（§6.1）| 文档所述能力，未在本阶段核实 |

---

## 3. 现状盘点

### 3.1 已具备的能力（第一期无需重做）

| 能力 | 位置 | 状态 |
|---|---|---|
| 缓存字段提取 | 默认探测若干 cache-read 字段；具体上游字段与计费口径需实测 | `src/services/api/protocol/openai-adapter.ts#DEFAULT_USAGE_CACHE_FIELDS` | ⚠️ 不等同于精确 hit/miss |
| 未命中 token | `inputTokens` 可能是扣除已知缓存字段后的推算值；不可直接称服务端 miss | `src/services/api/protocol/openai-adapter.ts#toUsage` | ⚠️ 标明估算 |
| 非流式 usage 字段形状 | 非流式响应只有 `prompt_tokens_details.cached_tokens`，**没有** `prompt_cache_*` → miss/creation 不可得，`inputTokens` 只能是推算值（2026-11-28 实测，§4.9.3）| `src/services/api/protocol/openai-adapter.ts#DEFAULT_USAGE_CACHE_FIELDS` | ⚠️ 流式/非流式口径不同 |
| usage → `cache_read_input_tokens` → cost-tracker | `openai-to-sdk.ts` 映射 + `addToTotalSessionCost` | `src/services/api/protocol/openai-to-sdk.ts#cache_read_input_tokens`、`src/cost-tracker.ts#addToTotalSessionCost` | ✅ 管道通 |
| `reasoning_content` 回传 + 字段探测（DeepSeek V4 多轮必需）| 受 `assistantReasoningPassthrough` 控制，**默认 false 会丢弃** | `src/services/api/protocol/openai-adapter.ts#assistantReasoningPassthrough`、`#reasoningContentFields` | ⚠️ 需按 provider 显式开启 |
| `usageCacheFields` 可覆盖探测表 | 只能覆盖 read / creation，miss 字段仍硬编码 | `src/services/api/protocol/openai-adapter.ts#usageCacheFields` | ⚠️ miss 不可配置 |
| 缓存打破检测（**未被 `isAnthropic` 门控**）| `checkResponseForCacheBreak` | `src/services/api/claude.ts#checkResponseForCacheBreak` + `promptCacheBreakDetection.ts` | ⚠️ 被 `feature('PROMPT_CACHE_BREAK_DETECTION')` 关闭 |
| 本地 mock 网关夹具 `startMockServer` | 可直接复用 | `tests/services/api/openai-a234.test.ts#startMockServer` | ✅ |
| `withFetch(fn)` 返回新 adapter 实例 | 可截获 wire | `src/services/api/protocol/openai-adapter.ts#withFetch` | ✅ |
| 供应商 max_tokens 上限夹取（deepseek 384000 / GLM 131072）| `clampMaxOutputTokens` | `src/services/api/protocol/openai-adapter.ts#clampMaxOutputTokens` | ✅ |
| **会话级前缀比较** | 按会话+agent 血缘逐条比较，输出 `compared` / `rebaselined` / `unavailable` | `src/services/api/cacheObservation.ts#observeRequest` | ✅ 已实现（2026-11-21） |
| **真实 wire body 留存** | trace 在 fetch 层记录 body + 脱敏 headers + turn | `src/services/trace/traceRecorder.ts` | ✅ E1 证据源已存在 |
| **provider 成本估算** | `adapterConfig.pricing` / `models.<id>.pricing`（每百万 token，含币种） | `src/utils/modelCost.ts#pricingToModelCosts` | ✅ 已实现（§7.1，估算非账单）|
| **价目快照（接口取价）** | `bun run pricing:sync` 抓 `/api/pricing` + `/api/ratio_config` + 账单 → `~/.claude/pricing-cache/<provider>.json`；运行时优先读快照，`settings.pricing` 兜底 | `src/services/api/protocol/pricing-snapshot.ts#snapshotAdapterPricing`、`scripts/gateway-pricing.ts#buildModel` | ✅ 已实测并提交（2026-11-23）|
| **trace 损坏行修复** | `trace repair`：补换行保护 + 打捞嵌入记录 + `.bak` 备份 | `src/services/trace/traceStore.ts#repairTraceFile` | ✅ 已实现（§4.9.2）|

**结论：数据管道已存在，缺的是"闭环 + 门禁"。**

### 3.2 影响方案的工程约束

| 约束 | 影响 | 应对 |
|---|---|---|
| `src/components/Stats.tsx` 是 React Compiler 产物（`react.memo_cache_sentinel` 内联）| 本阶段不改 UI | P0 只提供进程内 getter 和脱敏 debug 摘要 |
| `bun run typecheck`（`tsc --noEmit`）**当前 0 错误**（2026-11-21 实测；旧文档的 1953 错误/385 文件已不成立） | 类型安全网已可用 | 把 `bun run typecheck` 作为提交门禁；禁止新增 `as unknown as typeof import` 落点（附录 A 第 1 步）|
| `tests/setup.ts#vi.mock` 把 `feature()` 恒返回 `false` | "测试全绿"不能证明 feature-开路径可用 | 已提供 `tests/helpers/features.ts#withFeatures([...], fn)` |
| `scripts/build.ts#defaultFeatures` = `[]` | 所有实验特性默认关闭 | feature 名不存在于 `fullExperimentalFeatures` 时只能用 `--feature=` 手动开 |

### 3.3 三份当前"空壳"的真实状态（已取证）

| 能力 | feature | 参考源码 `Claude-Code` | MiniClaude | 可恢复性 |
|---|---|---|---|---|
| `HISTORY_SNIP` | `HISTORY_SNIP` | 10 行桩；`snipProjection` 导出名与调用方不匹配 | 39 行桩；导出名已对上 | ⚠️ 需自行实现（B 层）|
| `SnipTool` | `HISTORY_SNIP` | 仅 `prompt.ts` 一行 `SNIP_TOOL_NAME = 'snip'`，`SnipTool.ts` 不存在 | 目录不存在，`tools.ts:74` 写死 `const SnipTool = null as unknown as Tool` | ⚠️ 全新实现 |
| `REACTIVE_COMPACT` | `REACTIVE_COMPACT` | 3 行桩 | ✅ 2026-11-28 整条删除（模块 + 调用点的假门控 + 2 个测试）；413 恢复只剩 `tryCompactForOverflow`，见 §6.1 |
| `CONTEXT_COLLAPSE` | `CONTEXT_COLLAPSE` | 59 行桩 | 67 行桩；`query.ts:23-25` 同 | ❌ 放弃（media 剥离之外的收益低于维护成本）|
| `CACHED_MICROCOMPACT` | `CACHED_MICROCOMPACT` | `getCachedMCConfig()` 直接 `return null` | 实现完整，但 `getCachedMCConfig()` 硬编码 `enabled: false` | ❌ 放弃（需服务端 cache_edits，见 §11 范围表）|

> 根因：这些是 Anthropic ant-only 能力，在发布构建时被 Bun `feature()` 宏做死代码消除，因此**从未进入任何 sourcemap 恢复版**。参考源码里的桩连调用契约都不满足（导出名 `projectSnippedMessages` vs 调用方要求 `projectSnippedView`），属于纯 DCE 残渣。

---

## 4. P0：可观测与实验记录

> 工期：先实现最小观测，再估算完整报表；前置：无　**这是整个方案的闸门**

### 4.1 目标

记录 SDK 调用前的 adapter 请求对象摘要，并记录 provider 响应中的 usage 字段及其来源。该观测用于检查客户端请求转换和服务端字段是否存在；它属于证据等级 E0/E2，不直接证明缓存命中机制或账单金额。

观测器在 OpenAI adapter 构造 SDK 请求参数后、调用 SDK 前生成摘要。该对象等同于 trace 录制层截到的 HTTP body（E1）的**上游**形态；两者对齐后可排除 SDK 序列化差异。跨请求消息前缀比较已实现，但只在同一会话血缘内进行（见 §4.3）。

### 4.2 数据结构

```ts
export type ComparisonStatus =
  | 'unavailable'   // 该血缘没有上一条请求可比（进程内首条，或拿不到血缘键）
  | 'compared'      // 与上一条同血缘请求逐条比较过
  | 'rebaselined'   // 同血缘但消息数变少：压缩 fork / 摘要 / 侧链，不算断裂

export type RequestObservation = {
  requestId: string
  lineageHash: string            // 血缘键的 8 位哈希（不含原始 session/agent id）
  turn: number
  requestHash: string
  comparisonStatus: ComparisonStatus
  prefixBrokenAt: number | null  // 首个差异消息位置；null = 共享前缀一致
  messagesAppendOnly: boolean | null  // 纯追加；不可判定时为 null
  prefixTruncated: boolean       // 消息数超过跟踪上限 → 追加判定不成立
  modelChanged: boolean | null
  toolsChanged: boolean | null
  systemChanged: boolean | null
}

export function observeRequest(payload: unknown): string   // 返回 requestId
```

比较键 = `getSessionId()` + `getAgentContext()?.agentId`：主线程与每个 subagent 各自一条血缘，互不污染基线（见 §4.3）。血缘键只是**客户端跟踪键**，不等同 provider 的缓存 key。

默认不落盘原始请求内容。启用 debug 日志时会写入脱敏摘要，其中可能包含可关联请求的哈希与 usage 计数；如需原文快照，必须另行授权、脱敏并规定访问控制和清理周期。

### 4.3 比较 adapter 请求对象

已实现，规则如下（与 `src/services/api/cacheObservation.ts#observeRequest` 一致）：

1. **按血缘隔离**：`getSessionId()` + `getAgentContext()?.agentId` 作为比较键。此前用模块级全局「上一条请求」状态，并发 subagent / 压缩 fork 交替请求会互相污染基线，把无关请求报成断裂。
2. **逐消息哈希比较**：每条消息一个 sha256（上限 2048 条）。共享前缀不一致 → `prefixBrokenAt=首个差异位置`；一致且条数增加 → `messagesAppendOnly=true`。
3. **条数变少 → `rebaselined`**：压缩 fork / 摘要请求 / 侧链会带更短的消息列表，此时只重建基线，**不输出断裂结论**。
4. **超上限 → `prefixTruncated=true`**：该轮及之后的追加判定不成立，分析器必须显式告警。
5. **model/tools/system 变化单独标记**：断裂点与三者同时变化时，属“换血缘”，不能归因于消息改写。

哈希开销：每轮约为「消息数 × 单条 JSON sha256」，相对一次 API 调用可忽略；上游若需更大规模可换成滚动哈希，但碰撞漏报风险必须写进报告。逐消息哈希**只用于定位差异位置**，相等不当作内容相等的证明。

### 4.4 接线点

在 `src/services/api/protocol/openai-adapter.ts#sendStream` 与 `#sendNonStreaming` 里，请求参数构造后、SDK 调用前调 `observeRequest`；解析响应 usage 时经 `#toUsage` 调 `observeUsage` 并记录字段来源。覆盖流式和非流式请求，且不得记录认证头或原始敏感内容。需要 E1 证据时用 trace 录制层（`src/services/trace/traceRecorder.ts`）的 body 与观测对象对齐，不必自行再写一套 wire 捕获。

### 4.5 输出方式

P0 只提供进程内 report getter 和脱敏 debug 摘要；启用 debug 日志时摘要会写入所选日志出口。摘要不含原始 payload。当前不新增 `/cache` 命令、statusLine UI 或累计花费展示。

### 4.6 配置项

P0 暂不增加 settings 配置；观测器在进程内保留脱敏摘要，debug 日志开启时将摘要写入所选日志出口。原始 payload 不落盘。是否增加用户配置或原始请求快照，须根据实验需求另行评审。

### 4.7 验收：判定树

先验证 adapter 请求对象观测和 usage 字段来源。服务端没有明确 hit/miss 字段，或字段语义无法由文档、实测和账单确认时，将字段标为不可确认，不得把 `input_tokens` 当作明确 miss。前缀是否变化可在同一血缘内由观测器判定（§4.3）；跨进程/多实例的会话序列与真实 wire body 需用 trace（E1）外部重建。只有拿到 E3（账单或网关侧缓存/路由日志）后，才设计缓存因果实验。


### 4.8 已知可能扰动前缀的嫌疑点

| # | 嫌疑 | 位置 | 预期 |
|---|---|---|---|
| 1 | `[id:...]` 标签注入 | `src/utils/messages.ts#isSnipRuntimeEnabled` | 已被恒 false 挡住 ✅ |
| 2 | `date_change` 附件 | `src/utils/attachments.ts#getDateChangeAttachments` | 仅跨日追加，session 内稳定 ✅ |
| 3 | system prompt 内 `CWD` + `Date: ${getSessionStartDate()}` | `src/constants/prompts.ts#getSessionStartDate` | 用 session 起始日期而非 `now()`，session 内稳定 ✅ |
| 4 | 工具结果 smooshing | `src/utils/messages.ts` 的 smoosh 段（注释 “The smoosh itself folds…”）| 应幂等，需测试锁死；若 `prefixBrokenAt` 落在非末位，即为就地改写实证 |
| 5 | `isMeta` 合并语义 | `src/utils/messages.ts#isSnipRuntimeEnabled` 第二处调用 | 依赖 snip 开关，当前不受影响 |
| 6 | reasoning-only assistant 消息 | **受 `assistantReasoningPassthrough` 控制，默认 false ⇒ thinking 被丢弃**（`openai-adapter.ts#assistantReasoningPassthrough`）| 与同处注释“DeepSeek V4 要求回传”矛盾；需核对 provider 配置并加 wire 快照 |
| 7 | **多 thinking 块聚合顺序** | `src/services/api/protocol/openai-adapter.ts#assistantReasoningPassthrough`（`reasoningContent += block.thinking`）| 顺序 = 块顺序，可用单测锁住 |
| 8 | 工具数组顺序 | `getAllBaseTools()` + MCP 发现序 | session 内稳定，跨 session 变化（可接受）|

---

### 4.9 实施状态与观测结果（2026-11-11，2026-11-21 修订）

摘要行由 `logForDebugging` 输出。非 debug 会话不会写入日志，但仍执行请求对象与逐条消息哈希、内存记录，因此不是零开销（开销量级：每轮“消息数 × 单条 sha256”）。开启 `--debug`、`--debug-file` 或 `--debug-to-stderr` 时，脱敏摘要会写入所选日志出口；摘要不包含原始请求正文。

分析器：`bun run analyze-cache-obs <日志...> [--json]`（等价 `bun run scripts/analyze-cache-obs.ts`），输出请求、usage、前缀状态和字段判定。`hit-field-reported` 表示至少一个 usage 出现已配置的 hit 字段；`hit-field-absent` 表示未观察到该字段；`no-data` 表示没有 usage 记录。这些状态不证明缓存规则、实际命中或费用。分析器不计算命中率。旧版日志（无 `comparisonStatus`）会被兼容读取：带 `appendOnly=` 的按 `compared`，更早只有 `prefixBrokenAt` 的按“null=无可比较基线”处理。

| 观测内容 | 当前行为 | 结论边界 |
|---|---|---|
| 请求摘要与 usage | 每个 OpenAI-compatible 请求都会计算并保留脱敏摘要；debug 开启时写入摘要日志 | 不保存原始请求正文 |
| 跨请求消息比较 | 按会话+agent 血缘比较（`compared` / `rebaselined` / `unavailable`） | 只能说明客户端 payload 的前缀是否稳定，不等于服务端命中 |
| 分析器判定 | `hit-field-reported` / `hit-field-absent` / `no-data`，并对 `prefixTruncated` / `rebaselined` 单独告警 | 仅说明 usage 字段与客户端前缀，不代表缓存或计费结论 |

#### 4.9.1 obs.log 回读结论（2026-11-21）

对同一份 `C:\Users\Dell\.claude\debug\obs.log`（166 request / 166 usage）重算：

| 指标 | 数值 |
|---|---|
| `prefixBrokenAt=null` | 1（仅首条请求）|
| `prefixBrokenAt=数字` | 165，取值 0→339，随消息数**单调不减**（每轮约 +2）|
| `appendOnly=true` | 0 |
| `toolsChanged=true` | 3 |
| `modelChanged=true` / `systemChanged=true` | 0 / 0 |

结论与用途：

1. 165/166 轮都报“断裂”且断点线性增长，是**修复前构建的假阳性**（共享前缀一致、仅长度增长时也写了断点），而非“历史消息被就地改写”的实证。同一日志中 `appendOnly=true` 为 0，与该判断一致。
2. 因此这份日志**不能**作为前缀改写或缓存丢失的证据；它恰好说明“把比较降级为恒 `unavailable`”不是正确修复——正确做法是保留比较并修正语义（2026-11-21 已改：纯追加必须输出 `messagesAppendOnly=true` + `prefixBrokenAt=null`，并有回归用例 `marks an append-only turn as compared + appendOnly`）。
3. `toolsChanged=true` 的 3 轮说明同一会话内工具数组确实变过（符合 §4.8 #8），这类轮次不得与“消息改写”混读。
4. 复跑：`bun run analyze-cache-obs C:\Users\Dell\.claude\debug\obs.log`；新日志会附带 `lineage=`，可据此把主线程与 subagent 分开看。

**真实数据来源与统计**

已读取：

- `C:\Users\Dell\.claude\debug\obs.log`
- `C:\Users\Dell\.claude\traces\2026-11-10\fb95c3d9-e840-458b-b696-663993dc150e.jsonl`

一次 `deepseek-v4.1-flash` 真实流式长会话的脱敏统计：

- debug 观测器记录 166 个 request 和 166 个 usage；当时分析器使用旧标签 `determinable`，只表示至少观察到一个 hit 字段，不代表缓存机制或计费语义已判定。
- trace：164 个可解析 request、164 个 response；HTTP status 全部为 200；全部请求为 `stream=true`。
- 真实 finish reason：`tool_calls` 161 次、`stop` 3 次。
- 164 条 usage 均含 `prompt_tokens`、`prompt_cache_hit_tokens`、`prompt_cache_miss_tokens`、`prompt_cache_write_tokens`；`prompt_tokens = hit + miss` 为 164/164，`prompt_cache_write_tokens = 0` 为 164/164。
- 161 个带工具调用的 response，其首个 tool-call chunk 均有 id；没有采到“首 chunk 缺 id、后续才补 id”的 fallback 样本。
- 未出现 400/413/422、`rawText` 错误体或缺失 chunk `id`/`model` 的样本。

该数据确认真实流式请求中观测到了 provider 上报的 hit/miss 字段及正常工具调用结果；trace 的 body 可作 E1 与 `cache-obs` 摘要对齐，但仍不确认缓存规则或账单费用。当前没有逐请求账单或网关路由日志（E3）。

trace 文件在 turn 38/39 附近存在 request/response 配对缺口，并有 2 条外层 JSONL 记录无法独立解析；因此 trace 可用于趋势、字段分析与 wire 对比，但暂不作为完美的逐请求审计源（配对缺口属 trace 模块 bug，见 `docs/TODO-trace-fixes.md`）。

**实施偏差**

| 计划声明（§4.2） | 实现 | 理由 |
|---|---|---|
| `observeResponse(usage)` | `observeUsage(usage, source, fields, requestId)` | 需区分 `stream` / `non-stream`，并能与请求按 requestId 关联 |
| 单条 `CacheObservation`（请求+用量合一） | `requests[]` / `usages[]` 分离 | 两条路径触发时机不同（发送前 vs 解析后），合一需要额外对齐状态 |
| 计划字段 `messagesAppendOnly` / `comparisonStatus` | 已按计划实现；另加 `lineageHash`（血缘键哈希）| 无血缘隔离时并发 subagent/fork 会互相污染基线（§4.9.1）|
| `estimatedUncachedInputTokens` | 未实现 | 该字段被定义为 adapter 推算值；在真实口径确认前引入，容易与真实 miss 混淆 |
| `ratio` | 未实现 | §4.7 规定「hit/miss 同口径且经证实后才计算」；A1 未完成，故不计算 |
| `resetCacheObservation()` | `resetCacheObservationForTestingOnly()` | 测试专用复位接口不暴露为生产操作 |

**已知限制**

1. 进程内报告为环形缓冲 100 条；debug 摘要逐条写入所选日志出口，不受此限。基线另按血缘保存在内存（上限 64 条血缘，LRU 淘汰）。
2. 比较键是**客户端**会话+agent 血缘，不是 provider 的缓存 key；跨进程、跨实例、重放历史会话都没有可比基线（状态为 `unavailable`）。
3. 埋点仅在 openai-compatible adapter；anthropic 路径（如 `keketoken-claude`）无观测，不能据其判断本链路行为。
4. 逐消息哈希相等不等于内容相等（碰撞风险）；差异定位以哈希为准，需要零风险时改用规范化 JSON 全量比较。

**本轮进度**：请求摘要、会话级前缀比较、usage 记录已接入流式和非流式 adapter 路径；摘要只包含哈希与 usage 字段，不保留原始正文。分析器除字段判定外，还能区分 `compared` / `rebaselined` / `unavailable`，并对 `prefixTruncated`、旧日志兼容、“换血缘”分别标注。

**验证结果**（2026-11-21 实测）：`bun run vitest run` → 218 个测试文件 / 2094 用例通过（3 skipped）；`bun run typecheck`（`tsc --noEmit`）0 错误。这些命令未访问真实网关。

**未完成验证**：历史真实流式记录和控制变量实验只证明 provider 曾返回相应 usage 字段及若干数值模式。缓存因果、逐请求账单、TTL 和跨会话／实例行为仍未确认（E3 缺失）。P1 前缀改写、压缩恢复和成本决策尚未启动。

#### 4.9.2 E1 wire 对齐与 trace 修复（2026-11-21）

此前「无法核实实际 HTTP body」的判断不成立：trace 录制层（E1）早已保存真实 body，缺的只是与 E0 摘要自动对齐的工具。已补齐：

- **对齐器**：`bun run align-cache-obs-trace --obs <debug.log...> --trace <session.jsonl...> [--json]`（`scripts/align-cache-obs-trace.ts#alignObservations`）。按 `requestHash ↔ sha256(JSON.stringify(trace.body))` 前 8 位配对（E0≡E1 的强校验），未命中的再按出现顺序兜底并标注 `matchMethod=order`；usage 逐字段对照，损坏行与缺口显式告警。
- **修复器**：`trace repair <sessionId> | --file <path> [--all]`（`src/services/trace/traceStore.ts#repairTraceFile`）。丢弃无法解析的残行，并从交错行里按括号配对打捞嵌入的完整记录；原文件备份为 `<file>.bak`。
- **写入侧加固**：`appendTraceRecord` 追加前检测文件末尾是否为换行，半条记录时先补 `
`（`#needsLeadingNewline`）。这样被 kill 残留的残行最多丢自己，不会连带吞掉下一条完整记录。

**2026-11-10 真实会话实测**

| 指标 | 结果 |
|---|---|
| 原始 trace | 164 request / 164 response / **2 行损坏** |
| E0↔E1 hash 配对 | **164/164 全中**（obs 侧 `requestHash` 与 wire body 哈希一致） |
| usage 双侧对照 | **164/164 一致**（`prompt_cache_hit/miss_tokens`、`prompt_tokens` 完全相同） |
| 未配对的 obs 请求 | turn=2、40（turn=2 仅 201 prompt tokens，疑似被中止；turn=40 被损坏写入吞掉） |
| `trace repair` 结果 | kept=329、dropped=2、**salvaged=1**（打捞出被吞掉的 turn=39 request） |
| 修复后复查 | 损坏行 0；request/response 缺口只剩 turn=38 response（该行大记录被截断，无法恢复） |

**根因**：该会话保存在 2026-11-10 的构建里，`appendTraceRecord` 尚未按文件加锁（`withLock('trace:<file>')` 在 2026-11-13 的 de2bb2f 才加入），一次 1.8MB 的 response 写入与下一条 request 写入交错成一行，于是「turn 38 少 response、turn 39 少 request」看起来像配对缺口，实际是一次写入事故。

**结论边界**：对齐成功只说明客户端 E0 与 E1 等价、usage 字段两侧同源（E2），仍不能推出网关缓存命中规则或计费口径（E3）。trace 里 1.8MB 级 response 来自逐条 SSE 留存（`TRACE_STORE_STREAM_EVENTS=true`）；对齐只需要 body/usage，排查期间建议关闭该开关以控制文件体积。

#### 4.9.3 非流式 usage 字段形状（2026-11-28）

`bun run probe:nonstreaming` 发出一条真实非流式请求后，同一条 `deepseek-v4.1-flash` 的 usage 是：

```json
"usage": { "prompt_tokens": 37, "completion_tokens": 14, "total_tokens": 51,
           "prompt_tokens_details": { "cached_tokens": 0 },
           "completion_tokens_details": { "reasoning_tokens": 12 } }
```

而流式样本（§4.9.1 的 164 条）报的是 `prompt_cache_hit_tokens` / `prompt_cache_miss_tokens` / `prompt_cache_write_tokens`。

结论：**同一模型的 usage 字段形状随 `stream` 变化**。

| 侧 | 非流式 | 流式 | 影响 |
|---|---|---|---|
| read（hit） | `prompt_tokens_details.cached_tokens` | `prompt_cache_hit_tokens` | 两边都能取到（`DEFAULT_USAGE_CACHE_FIELDS` 已覆盖）|
| miss | **无字段** | `prompt_cache_miss_tokens` | 非流式下 `inputTokens` 只能是推送值（`prompt − hit − creation`），`reportedMissTokens=null` |
| creation | 无字段 | `prompt_cache_write_tokens` | 同上 |

对齐事实：这条非流式请求的 E0 `requestHash` 与 E1 `wireHash` **64 位全等**（`prefix8Match=true` 是弱断言，实测连尾都对），trace 有 1 request + 1 response，请求体只有 `model/messages/stream/max_tokens`。样本见 `tests/fixtures/nonstreaming/`。

**只有一条样本，且不再补采**：同结构重复请求只会得到另一组数值，不解释命中规则（那是网关侧日志的事）；图片梯度已经验证过“重复采样不出新信息”。

### 4.10 历史控制变量实验与边界

本节汇总此前长请求实验的脱敏方法、数据和费用假设。实验按固定顺序连续请求，不能排除轮内缓存状态、路由或缓存生命周期等混杂因素；usage 变化不单独证明缓存因果或实际费用。后续实验记录继续维护在本节，不另建实验说明文档。

**历史运行方式**：脚本 `bun run experiment:cache-prefix` 向 OpenAI-compatible `/chat/completions` 发送七个非流式 case。每轮生成唯一 `runId`，嵌入约 2.5–2.7 万 prompt-token 的长文本；该 marker 只降低跨轮旧缓存污染，不保证冷缓存。脚本支持通过环境变量设置 endpoint、API key、model、输出路径及费率，并提供离线改价参数。结果不保存 prompt、密钥或原始错误文本。




**七个历史实验 case**：

| `same-request-1` | 基准请求 | 观察首次请求；不假定冷缓存 |
| `same-request-2` | 完全相同的请求对象 | 观察重复请求 usage |
| `append-only` | 在消息尾部追加内容 | 观察追加情形 usage |
| `prefix-early-change` | 修改长 user 内容前段 | 观察前段变化后的 usage |
| `prefix-late-change` | 修改长 user 内容末段 | 观察末段变化后的 usage |
| `system-changed` | 只改变 system 消息 | 观察 system 变化后的 usage |
| `tools-changed` | 只改变 tool 描述 | 观察工具描述变化后的 usage |

结果须按每个请求保留 `status`、`requestHash`、`prompt_tokens`、provider 上报的 cache hit/miss/write 字段、`elapsedMs` 和错误标记。只有 usage 字段同时满足可解释性和 `prompt_tokens = hit + miss` 时，脚本才输出费率估算；字段缺失或不一致时估算为 null。`usage.credit` 原样记录作 provider 返回值，不当作已确认货币金额。

**用户提供的 DeepSeek Flash 人民币估算费率**（人民币/百万 token；由用户提供，非本方案独立核价）：

| 时段 | 未缓存输入 | 输出 | 缓存读取 | 缓存写入 |
|---|---:|---:|---:|---|
| 峰时 | ¥0.50/M | ¥2.00/M | ¥0.01/M | 未提供 |
| 谷时 | ¥0.25/M | ¥1.00/M | ¥0.005/M | 未提供 |

公式：`(miss × input_rate + hit × cache_read_rate + completion × output_rate) / 1,000,000`。未提供缓存写入价格时不计写入成本，并在结果中标记 `cacheWriteCostIncluded=false`；若存在写入 token 且未配置写入费率，则估算不可得。以上均为费率假设下的离线估算，不是网关账单或实际扣费。

**已有实验记录（脱敏）**：

- `docs/cache/cache-prefix-run-c1.json` 至 `c3.json`：三轮各 7 个 case 均 HTTP 200。三轮 `prompt_tokens = hit + miss` 均成立（21/21）。重复请求和追加请求均报告高缓存读取量；前段、system、tools 修改后读取量回到 256 tokens。末段修改在这三轮中也报告高读取量。首个请求每轮报告 256 cached tokens，因此不能当作零命中基线。`credit` 在高/低 cache-read 组间分别呈现约 0.02 与 0.79–0.83 的稳定差异，但其单位和账单语义未确认。
- 最新已存一轮 `docs/cache/my-pricing.json`：7 个 case 均 HTTP 200；`same-request-2` 与 `append-only` 各报告 27,392 hit，`prefix-late-change` 报告 0 hit。该结果与旧三轮末段修改时的高 hit 不同；它是单轮观测，不能单凭此推断缓存根因或普遍规则。
- 离线人民币重算 `docs/cache/本轮人民币离线重算.json` 使用用户确认的谷时费率；其中 `same-request-1` 到 `same-request-2` 的估算差异反映费率假设与 usage 变化，不构成账单证明。缓存写入价格仍未知。此前账单列表与详情曾有 ¥0.000001 差异，原因未确认。
- 早期 a1–a8 记录显示同一网关短实验的重复请求字段数值未变化；b1–b6 记录没有可用的缓存 hit/miss 字段。它们不能替代后续长前缀控制变量结果，也不作为费用证据。
- **E3 已取得（2026-11-23）：网关逐请求账单**。`GET /api/log/token`（one-api/new-api 系）返回逐请求 `quota` / `raw_cost` / `cache_tokens` / `input_price` / `cache_price` / `completion_price` / `matched_tier`，抓取与复核见 `bun run billing:gateway`（`scripts/gateway-billing.ts`），样本在 `tests/fixtures/gateway-billing/`，回归在 `tests/gateway-billing.test.ts`。
  - 公式在 100 条真实记录上逐条复算，`raw_cost` 最大相对误差 **2e-14%**：
    `raw_cost = (prompt − cache) × input_price + cache × cache_price + completion × completion_price`
  - `quota = round(raw_cost × 倍率)`，实测倍率中位 **0.125**（offpeak 档与渠道分组叠加；文档里没有，只能从数据反推），取整偏差 ≤ 1 quota。
  - `500000 quota = $1`（与 `/api/usage/token` 累计用量、`/v1/dashboard/billing/usage` 区间金额互校）。
  - **有效单价：未命中 $0.25/M、命中 $0.005/M、输出 $1/M → 命中 : 未命中 = 1 : 50**，与本文引用的费率数字一致，但**币种是 USD**（早先记作 ¥ 属标注错误）。
  - 同一批样本（100 条）：命中占输入 token 74.7%，但 **miss 仍占总成本 87.6%**——命中率再高也压不动 miss 那一截，这是 P1 的量化前提。
- **`credit` 不是货币（更正前一条推断）**。同一条请求双侧对照（客户端 `usage.credit` ↔ 账单 `#3774419`）：`credit 0.12` ↔ `raw_cost 3676` ↔ `quota 460` ↔ **$0.00092**，即 `credit ≈ raw_cost / 30400 ≈ quota / 3800 ≈ $0.0077`。三组独立样本（0.12 / 0.91 / 29.44）比值一致（±0.5%），说明它线性但**单位未知**（响应里另有 `usage.quota.percent`，疑与订阅额度挂钩）。由此：早先由 `credit` 推出的「hit/miss ≈ 1:30」**作废**——那是把账务积分当成了钱；真实计费比值以账单为准，即 **1:50**。
- **可执行结论**：`adapterConfig.pricing` 应按账单填 `inputMissPerMillion: 0.25`、`inputHitPerMillion: 0.005`、`outputPerMillion: 1`、`currency: "USD"`；§7.1 示例里的 `currency: "CNY"` 会让显示金额高估一个汇率倍数。
- **峰谷档（已可由 `pricing.tiers` 表达，2026-11-23）**：`GET /api/pricing` 的 `billing_expr` 显示 `deepseek-v4.1-flash` 按北京时间分档：`09:00–12:00`、`14:00–18:00` 为 `peak`（p×2.0 + c×8.0 + cr×0.04，即 miss **$0.50/M**、hit **$0.01/M**、out **$2/M**），其余时段 `offpeak` 为上述半价。基础价存 `offpeak`，峰时用档位表乘 2（见 §7.1）；未配档位时白天会按半价显示。
- **`glm-5.3-flash`（同 provider 的 haiku 档）走经典倍率路径，无峰谷**：实测一条 `24 prompt + 4 completion` 的真实记录，`quota = round(24×0.4×0.25 + 4×0.4×3.5×0.25) = round(3.8) = 4` 完全对上（`group_ratio` 同为 0.25）。有效价：miss **$0.20/M**、hit **$0.0575/M**（`cache_ratio` 0.2875）、out **$0.70/M**。
- **未配价格的两个 provider**：`gpt-6.1-sol`、`claude-sonnet-5-5` 当前上游持续 `502/503`，拿不到任何真实账单记录，分组倍率无法确定（它们的 `enable_groups` 与 deepseek 不同，不能套用 0.125）。因此**不写推导值**，两个 provider 的成本显示仍为 0；`/api/pricing` 里它们的系数已记录（gpt: `p×2 + c×10 + cr×0.1 + cc×2.5`，claude: `model_ratio 1 / completion 5 / cache 0.05`），待有成功请求后一条账单即可标定。
  - **2026-11-23 补充**：分组倍率现在可从 `GET /api/ratio_config` 的 `group_ratio` 直接读（`claude` 0.35、`gpt_pro` 0.25、`gpt_稳定` 0.35），所以 `claude-sonnet-5-5` 的价格不必等账单；`gpt-6.1-sol` 仍卡住——它的 `enable_groups` 是 `["2","16"]`，映射不到组名，且表达式按 `len` 分档（272k 两段），现有档位只有时间维度。两者均不进快照，继续走 `settings.pricing` 兜底。
  - **2026-11-28 已按配置落实（仍无账单标定）**：用户确认这两个 token 用 `gpt_pro`(0.25) / `claude`(0.35) 分组，于是按接口系数直接算出四条价，写进 `providers.<name>.models.<id>.pricing`——**放配置而不是代码**：换中转站时这批常量整体作废，不该固化进仓库。
    - `gpt-6.1-sol[1m]`（`tiered_expr`，unit 0.49996，`len ≤ 272000` 档）：miss **$0.50/M**、hit **$0.025/M**、out **$2.50/M**、cache write **$0.625/M**
    - `claude-sonnet-5-5[1m]`（`ratio`，unit 1.0；该模型**不在 `/api/pricing`**，只在 `ratio_config`）：miss **$0.70/M**、hit **$0.035/M**、out **$3.50/M**、cache write **$0.875/M**（`create_cache_ratio` 为空，按网关自己在 tiered 路径上的 `cc = 1.25 × p` 惯例补）
    - 两个 provider 还补了不带 `[1m]` 的别名键，防止成本计算那侧去后缀后查不到；离线验证（本机装配适配器，不联网）确认 `openai` 侧 `getPricing` 能读到，`claude` 侧读不到（见下条）
    - ~~已知限制：`len > 272000` 档是 `p*4 + c*15 + cr*0.2 + cc*5`（价翻倍），`AdapterPricing` 只有时间分档 → 超长请求会**低估一倍**~~ **已修（2026-11-29，P-A）**：`AdapterPricing` 新增 `lengthTiers`，按 `promptTokens > aboveTokens` 选档；上面那组配置补一条档位即可（见 §7.1「长度档」），表达式解析已能识别 `len <= N ? A : B`。仍缺的是 token 自己的分组：读不到（`/api/token`、`/api/user/self`、`/api/log/self` 用 API 令牌一律 `401 未登录`），只能由用户提供
    - `providers.claude` 仍是 `type: "anthropic"` → 走共享 `AnthropicAdapter`（无 `getPricing`），这段价目**当前惰性**；要生效需改 `type` 为 `openai-compatible`，或手写 `pricing-cache/claude.json` 快照（**决定：就这样放着**，2026-11-28 用户决定；等换中转站或改 type 时再处理）

**结论与边界**：现有多轮数据支持“目标网关曾报告与请求前缀变化相关的缓存 usage 模式”，但末段修改结果并非跨轮稳定；不能据此确定网关内部缓存 key、路由、TTL 或因果规则。`credit` 与 hit/miss 的相关性不等于金额定义或账单对账；费率复算也不等于真实成本确认。要确认计费收益，必须逐请求核对网关费用明细；要解释单轮差异，需对应 Request ID 的网关路由/缓存日志。当前不再重复发送长请求；没有账单或服务端日志时，不继续推测。P1/P2/P3 仍保持未启动。

## 5. 后续候选：前缀稳定性

本节是待证实的后续方向，不代表已批准实施。只有 P0 的观测和目标网关证据足以支撑具体假设后，才另行确定实施范围。

### 5.1 候选测试

若 P0 证明目标 provider 存在可复现的前缀缓存规律，再增加 wire 快照测试。只在明确无压缩/重写的追加式场景断言 messages 前缀，并同时比较 model、tools 和相关请求参数。Mock 只能验证客户端 payload，不能证明服务端缓存命中。

### 5.2 候选扰动点

| # | 扰动点 | 修法 | 风险 |
|---|---|---|---|
| 6 | reasoning-only assistant 消息 | **默认被丢弃**（`assistantReasoningPassthrough=false`）；先确认目标 provider 是否已显式开启，再用 wire 快照锁住形态 | 不属于当前 P0 |
| 7 | 多 thinking 块聚合顺序 | 实现是 `reasoningContent += block.thinking`（顺序=块顺序）；补单测锁住，不改语义 | 不属于当前 P0 |
| 8 | 工具数组顺序 | 先观测真实 payload；不预先排序，避免改变请求语义/现有会话行为 | 不属于当前 P0 |
| 4/5 | smoosh / isMeta 合并 | 补幂等测试锁死，不改逻辑 | 低 |

### 5.3 可选：打开打破检测

`PROMPT_CACHE_BREAK_DETECTION` 在 `fullExperimentalFeatures` 中，且 `checkResponseForCacheBreak`（`src/services/api/claude.ts#checkResponseForCacheBreak`）**没有 `isAnthropic` 门控**：

```bash
bun run build --feature=PROMPT_CACHE_BREAK_DETECTION
```

⚠️ 但其快照字段是 Anthropic 概念（`systemHash` / `cacheControlHash` / `betas[]`），在 openai 路径上这些为空 → 只能作为 P0 的补充信号，**不可作为主依据**。

### 5.4 验收

- prefix/wire 测试进 CI 且为绿；其结论仅限客户端 payload 稳定性。
- 在真实网关上做重复请求和控制变量实验，记录服务端缓存字段与账单；未获得可解释、可复现的证据前，不宣称“纯追加比例”意味着缓存有效，也不进入依赖特定缓存语义的 P3 自动决策。

---

## 6. 后续议题：超限恢复与压缩

以下内容保留为后续研究背景，不属于当前 P0 实施范围，也不构成已批准的实现契约。应在 P0 完成后，依据真实 provider 错误形状、压缩状态机和账单数据另行评审。


### 6.1 `reactiveCompact`：现状、增量价值与剩余缺口

**现状（2026-11-28 收口）**：`reactiveCompact` 这条 ant-only 支线已**整条删除**——`feature('REACTIVE_COMPACT')` 不在 `fullExperimentalFeatures` 里，`reactiveCompact` 在所有构建里恒为 `null`，于是 `query.ts` 与 `compact.ts` 里那几处 `reactiveCompact?.x` 是**假门控**（看着在守，实际恒 false）。现在 413 的完整处理是：扣留 → （collapse drain）→ 一次 `tryCompactForOverflow` 溢出压缩（`src/query/overflowRecovery.ts`），压缩后没有 token 进展就露出错误并结束（`tests/query/contextOverflowRecovery.test.ts`、`tests/query/queryLoop.recovery.test.ts`）。媒体超限（图片/PDF/多图）由 `src/query/mediaRecovery.ts` 独立承担剥离重试。

```ts
// src/query.ts（节选）：PTL 只有一条恢复路径，且单轮只救一次
let compacted: CompactionResult | undefined
if (isWithheld413 && !hasAttemptedOverflowCompact) {
  const overflowCompacted = await tryCompactForOverflow({ /* compact: compactConversation ... */ })
  if (overflowCompacted !== undefined) compacted = overflowResult
}
```

因此原“原生缺陷 #1、任何 413 都终止本轮”的判断作废，优先级需重排。真正剩下的缺口：

| # | 缺口 | 现状 | 影响 |
|---|---|---|---|
| 1 | **媒体超限无恢复** | ✅ 已修复（2026-11-23）：扣留判定改用 `src/services/api/errors.ts#isMediaSizeErrorMessage`，恢复走 `src/query/mediaRecovery.ts#tryStripMediaForOverflow` | 图片/PDF/多图 413 可剥离后重试一次 |
| 2 | PTL 判定 | ✅ 已收口（2026-11-28）：stub 门控删除，判定只由 `src/services/api/errors.ts#isPromptTooLongMessage`（错误正文）+ `error-classify.ts` 的超长措辞归一化决定 | 非标准超长错误体已在 §6.2 归一化，并有 fixture 驱动回归 |
| 3 | 恢复不保热前缀 | overflow 压缩未携带 `cacheSafeParams` | 压缩后整段前缀作废（对 E2/E3 的影响待实测）|
| 4 | strip-retry 层级 | ✅ 媒体部分已补（2026-11-23，见 `src/query/mediaRecovery.ts#tryStripMediaForOverflow`）；token 层面（按 gap 分组裁剪）仍未做 | 超大媒体不再必然终止本轮；纯超长仍靠整段摘要 |

**已删除的假门控**（2026-11-28）：`query.ts` 里的 `reactiveCompact?.isReactiveCompactEnabled()` / `reactiveCompact?.isWithheldPromptTooLong()` / `reactiveCompact?.tryReactiveCompact()`，`commands/compact/compact.ts` 的 `isReactiveOnlyMode()` 与 `compactViaReactive`，`autoCompact.ts` 的 reactive-only 抑制分支，`analyzeContext.ts` / `TokenWarning.tsx` 的 reactive-only 显示分支，以及 `services/compact/reactiveCompact.ts` 与它的两个测试。状态机 reason 同步改名 `reactive_compact_retry` → `overflow_compact_retry`，变量 `hasAttemptedReactiveCompact` → `hasAttemptedOverflowCompact`。

**为什么选择删而不是补**：补一条真的 reactive compact 等于把 PTL/auto-compact 的门控一起打开，而它的增量价值（保留尾部上下文）在拿到网关侧缓存证据前无法量化；媒体的收益确定且已独立实现。删掉假门控后，`bun run typecheck` 与全部调用点类型检查仍为零错误，行为除了“不再有恒 false 的隐藏分支”之外不变——由 `tests/query/queryLoop.recovery.test.ts` 逐分支锁定。

**当前 PTL 契约**（2026-11-28 起，`reactiveCompact` 已删除）：

| 环节 | 位置 | 契约 |
|---|---|---|
| 扣留判定 | `src/query.ts` 内联表达式 | `isPromptTooLongMessage(message)` + `isAutoCompactEnabled()` + `querySource` 不是 `compact`/`session_memory` |
| 恢复判定 | 内联 `isWithheld413` | 只看最后一条消息是否 PTL API 错误，与是否扣留独立（现状，见下 |
| 恢复动作 | `src/query/overflowRecovery.ts#tryCompactForOverflow` | 只接受“变小了”的压缩结果；抛错/无进展/已取消一律返回 `undefined` |
| 防螺旋 | `src/query.ts#hasAttemptedOverflowCompact` | 单轮最多一次；成功压缩后置 `true`，再遇 413 直接露出 |
| 状态机 | `src/query/transitions.ts#Continue` | 成功后 `transition.reason = 'overflow_compact_retry'` |

**已知口径不一致（保留现状，待评审）**：扣留条件是 `isAutoCompactEnabled()`，恢复条件不看它。于是 `DISABLE_AUTO_COMPACT` 下 413 会先被 yield 给调用方（SDK/UI 视为失败），随后仍会尝试一次溢出压缩。`tests/query/queryLoop.recovery.test.ts` 用「auto-compact 关闭时 413 不扣留但仍压缩」锁定这条行为；要统一口径需要先决定“413 恢复算不算自动压缩”，属产品决策。

**实现要点**：

1. **不要重写压缩逻辑**——直接复用 `compactConversation`（`src/services/compact/compact.ts#compactConversation`），恢复路径只改触发条件与重试记账。
2. `cacheSafeParams` 用于保住热前缀（与 P1 锁好的前缀协同）。
3. `hasAttemptedOverflowCompact` 防螺旋（`src/query.ts` 注释已说明：413 → hook 阻塞 → 重试 → 413 的死循环）。
4. `taskBudget` 的 carryover（`src/query.ts#taskBudgetRemaining`）需保留。
5. **媒体剥离与 PTL 分离**：媒体不依赖任何摘要/缓存语义，实现在独立模块 `src/query/mediaRecovery.ts`，防螺旋靠“媒体计数在剥离前后是否下降”，不引入新的 attempt 计数器。

### 6.2 provider-aware 错误识别（本链路独有）

现有 `ProtocolError`（`src/services/api/protocol/errors.ts`）只带 `statusCode` + `shouldRetry`，缺少语义分类。分类器已落地为 `src/services/api/protocol/error-classify.ts#classifyProviderError`：

```ts
export type ProviderErrorKind = 'context_length' | 'media_size' | 'rate_limit' | 'other'

export function classifyProviderError(statusCode: number, body: unknown): ProviderErrorKind
```

参考形状（**必须实测，不可照抄**）：

| Provider | 超长表现 |
|---|---|
| Anthropic | HTTP 413 / `prompt is too long` |
| OpenAI 官方 | HTTP 400 + `code: 'context_length_exceeded'` |
| 当前网关（keketoken） | 超长/媒体措辞**仍未知**；已实测的是「模型级权限」（见下）|

**已捕获的真实样本（2026-11-23，`tests/fixtures/provider-errors/`）**

| 场景 | 结果 | 含义 |
|---|---|---|
| `control_invalid_model` | `403`，`type=access_denied` / `code=model_not_allowed`，message **中文**（`令牌无权访问模型 …`）| 令牌有效；不能按状态码分类 |
| `context_length`（约 1.0M 估算 token）| **`200` accepted**，`prompt_tokens=896037`、`finish_reason=length`、`credit=29.44` | 896k 输入被接受 → 本网关/模型没有在 1M 前拒绝；要拿超长错误必须继续往上蹿（`context_length_x2`）|
| `many_images`（150 张 1x1 PNG）| `400`，`type=server_error` / `code:"400"`，内嵌 upstream 文案「这次对话的内容这个模型不接受…」+ `actions:[SWITCH_MODEL,…]` | **不是**媒体尺寸错误，是通用“内容/模型不接受”包装；无法与内容类拒绝区分 |
| `context_length_x2`（约 2.0M 估算 token）| `400`，`type=server_error` / `code:"400"`，文案「**exceeds the model limit**. Please shorten the content, remove large attachments, or start a new task.」+「本次输入加上历史对话超过了模型上限」+ `actions:[EDIT_INPUT,…]` | **真实超长样本**。`code` 无信息，只能靠文案；且这个句式原代码**认不出**（会只丢一条原始 400，不触发压缩）→ 已修，见下 |

两个教训写进分类器设计：

1. **不能按状态码分类**：同一个 `403` 既可能是凭据问题，也可能是模型权限问题；必须读 `code` / `type`。
2. **不能按英文措辞匹配**：错误文案是中英繁三语嵌套的，`isMediaSizeError` 现有英文子串（`image exceeds maximum` 等）在本链路极可能永不命中——这正是 §6.1 媒体恢复的已知限制。

**图片数量梯度实测（2026-11-23 第二轮，`tests/fixtures/provider-errors/keketoken__single_image.json` 等 5 个样本）**

| 图片数 | 结果 |
|---|---|
| 1 | `400 server_error` / `code:"400"`，文案与 150 张**逐字相同** |
| 2 / 10 / 50 / 150 | 同上（逐字相同）|

结论：**1 张就失败，且各档文案完全一致**，所以这不是「媒体尺寸/数量超限」，而是**模型能力不接受媒体**。因此：

- `media_size`（剥离后重试能救）**不含**这条文案，`isMediaSizeError` 继续只有 Anthropic 措辞；
- 用户侧行为由既有「400 + 会话含图片」兜底承担（`getAssistantMessageFromError` 改造④）：提示切到视觉模型，并且**不动**用户图片；
- ~~`context_length_x2` 仍未跑~~ **已跑并闭环（2026-11-23）**：2.0M 被拒 `400`，措辞归一化后 `isPromptTooLongMessage` 为 `true`（样本 `tests/fixtures/provider-errors/keketoken__context_length_x2.json`，回归见 §6.4）。

**分类器已实现（2026-11-23）**：`src/services/api/protocol/error-classify.ts#classifyProviderError` 只做三件事，每条都有样本支撑：

1. 读机器可读 `code`（`model_not_allowed` / `context_length_exceeded`）——文案会被本地化并被上游截断（`upstream 400: sue. …`），不可匹配；
2. PTL 兜底认 shim 归一化后的 `prompt is too long`；
3. 保留 Anthropic 媒体尺寸措辞表，`isMediaSizeError` 改为委托它（单一事实源）。

`code` 原先在 shim 里被丢掉，现写进 Anthropic 错误信封（`openai-fetch-adapter.ts#toAnthropicErrorResponse`）。否则 403 `model_not_allowed` 会落进通用 401/403 分支引导用户 `/login`——凭据其实是好的，白跑一趟。回归：`tests/services/api/provider-error-classify.test.ts` 逐条读上述 fixture 断言（含「图片梯度不得归为 media_size」的反向断言）。

**超长措辞归一化（2026-11-23 补齐）**：`context_length_x2` 的 2.0M token 首轮被拒，才发现本网关的超长文案（`exceeds the model limit` / `超过了模型上限`）不在 `normalizeContextLengthMessage` 的匹配表里——真实超长时它只会以一条原始 `400` 露出，压缩与 PTL 专用处理都不触发。已加入匹配器（无数字 → 归一化为 `prompt is too long (upstream: …)`，gap 交给调用方降级逐组压缩）。

窗口边界由此收敛：**896k 接受、2.0M 拒绝** ⇒ 本模型真实上下文在 0.9M–2M 之间，`contextWindow=1000000` 的配置落在区间内但仍属估计。

**探针已就绪（2026-11-23）**：`bun run probe:provider-errors`（`scripts/probe-provider-errors.ts#buildProbeScenarios`）从 `~/.claude/settings.json` 的 `providers.<name>.env` 取端点与密钥，默认 **dry-run**，加 `--yes` 才发请求：

```bash
bun run probe:provider-errors --provider keketoken            # 只看计划，不发请求
bun run probe:provider-errors --provider keketoken --yes      # OpenAI 兼容路由
bun run probe:provider-errors --provider keketoken-claude --yes  # Anthropic 协议路由
```

| 场景 | 内容 | 默认 |
|---|---|---|
| `control_invalid_model` | 不存在的模型（preflight：验证端点/鉴权，不耗 token）| ✅ |
| `context_length` | 按 `adapterConfig.contextWindow` + 8000 的超窗纯文本（约 4 MiB body）| ✅ |
| `many_images` | 150 张 1x1 PNG | ✅ |
| `single_image` | 1 张 1x1 PNG（图片能力基线）| ✅ |
| `images_2` / `images_10` / `images_50` | 图片数量梯度 | 探索性（`--all` 或 `--scenario`）|
| `context_length_x2` | 两倍窗口（约 2M token，约 ¥0.5 量级）| 探索性 |
| `oversized_image` | 声明 20000×20000 的 PNG 头，无像素数据 | `--all` |

`--scenario` 可重复（`--scenario single_image --scenario images_50`），便于只跑需要的项，避免重复发送 1M token 请求。

产物写 `tests/fixtures/provider-errors/<provider>__<scenario>.json`：`status` / `outcome`（`rejected` / `accepted` / `network_error`）/ `parsedError{type,code,message}` / 已脱敏截断的 `rawText` / `requestShape`（无正文，只有计数与 `bodySha256_8`）。请求正文与密钥**从不落盘**。

两点副产物：探针全部用 `stream: false`，顺带补齐 §10 A2 缺的非流式样本；`outcome=accepted` 本身也是结论——说明该网关**没有**这个限制（例如 `context_length` 被接受即说明本地 `contextWindow` 高估）。

### 6.3 压控 pruner（改造而非照抄）

是否会因 pruner 改动而损失缓存，取决于目标 provider 的缓存语义，不能预设为全 miss。只有在 P0 证实该行为且成本测量支持时，才把 pruner 限定在已决定压缩之后；否则依现有压缩策略与实际账单评估。参数沿用业界常见值（阈值 8192 码点 → 保留头 4096 + `middle pruned` 标记 + 尾 1024）也须通过目标模型上下文和质量测试确认。

### 6.4 验收

- 构造确定性的超限响应（mock 413 或经目标模型 tokenizer 验证的输入）→ 验证 `overflow_compact_retry` 状态转移与恢复行为；同时覆盖摘要失败、压缩后仍超限及重试耗尽
  - ✅ 2026-11-28 闭环：`tests/query/queryLoop.recovery.test.ts` 驱动真实 queryLoop（注入 `deps`，判定函数全用真件），逐分支覆盖：扣留→压缩有进展→重试成功、压缩无进展、压缩抛错、压缩后仍 413（单轮只救一次）、auto-compact 关闭、blocking-limit 预判
- **已有基线不得回退**：`tests/query/contextOverflowRecovery.test.ts`（无 token 进展时不接受压缩结果）必须继续绿
- 媒体超限（图片/PDF/多图 413）至少有一次可恢复路径，且压缩后仍超限时能干净地带着错误结束本轮
  - ✅ 单元级（`tests/query/mediaRecovery.test.ts`：剥离成功 / 无媒体 / 剥离无效 / 已尝试过 / 已取消）
  - ✅ 2026-11-28 端到端闭环（`tests/query/queryLoop.recovery.test.ts`）：图片剥离→重试成功、PDF 与 `tool_result` 内嵌媒体同样剥离、剥离后再次被拒→`image_error`、本轮无媒体时不扣留也不剥离、恢复前取消→`aborted_streaming`
  - ⚠️ 已知限制（2026-11-23 实测加重）：判定复用 Anthropic 措辞（`image exceeds` / `many-image` / `maximum of N PDF pages`）；OpenAI 网关措辞需 §6.2 的 fixture 到位后再扩。已采集到的 keketoken 媒体拒绝表现为通用 `400`「这次对话的内容这个模型不接受」+ `actions:[SWITCH_MODEL…]`，**与内容类拒绝不可区分**——若把它当媒体错误扩进词表，会误删用户图片后重试，因此暂不扩。
- 未达阈值时，wire 中的工具结果**逐字节保持原样**（快照对比）
- 用真实网关超长响应样本，PTL 判定返回 `true`
  - ✅ 2026-11-23 闭环：`keketoken__context_length_x2.json`（2.0M token 被拒）→ 归一化 → `isPromptTooLongMessage` 为 `true`。前半段在 `tests/services/api/provider-error-classify.test.ts`，后半段在 `tests/services/api/errors.test.ts`
  - ✅ 分类器已实现并有 fixture 驱动回归：`src/services/api/protocol/error-classify.ts#classifyProviderError`（403 模型权限、图片能力拒绝两条边界）

---

## 7. 后续候选：成本评估

本节仅记录待验证的评估方向，不代表已批准实现或定价契约。

> 工期：1–2 天　前置：P0、P2

### 7.1 provider 价格表（已实现）

OpenAI 路径 adapter 原先不参与成本计算（`getModelCosts` 对非 Anthropic 路径直接返回 0），导致 `cost-tracker` 对 DeepSeek/GLM 的数字恒为 0。现已支持在 provider 上声明价格表：

```json
"providers": {
  "deepseek": {
    "type": "openai-compatible",
    "adapterConfig": {
      "pricing": {
        "currency": "CNY",
        "inputMissPerMillion": 0.50,
        "inputHitPerMillion": 0.01,
        "outputPerMillion": 2.00
      }
    },
    "models": {
      "deepseek-v4-flash": {
        "pricing": { "currency": "CNY", "inputMissPerMillion": 0.25, "inputHitPerMillion": 0.005, "outputPerMillion": 1.00 }
      }
    }
  }
}
```

- **单位**：每百万 token（与 `docs/cache/*.json` 实验费率同口径，不再写 `0.5e-6` 这类小数值）。
- **解析顺序**：`models.<id>.pricing` → `adapterConfig.pricing` → 无（成本保持 0，既有 Anthropic 路径不受影响）。模型键与 `modelConfigs` 一致，用**请求模型名**。
- **字段**：`inputMissPerMillion`、`outputPerMillion` 必填；`inputHitPerMillion` 缺省按 miss 计（保守，不默认命中免费）；`cacheWritePerMillion` 缺省 0（无写入费率数据时不虚增，报告中须注明）；`currency` 仅影响显示符号（USD→`$`、CNY→`¥`、其它显示代码）。
- **分时（峰谷）档位**（`tiers` / `timezone`，2026-11-23 新增）：基础价视为窗口外价格，命中窗口时三项单价同乘 `multiplier`。窗口是半开区间 `[from, to)`，`from > to` 为跨天；`timezone` 为 IANA 名（**必须写网关的时区，不是本机时区**）；多个窗口重叠时取第一个。实现见 `src/services/api/protocol/pricing-tiers.ts#resolvePricingMultiplier`。

  ```json
  "pricing": {
    "currency": "USD",
    "inputMissPerMillion": 0.25,
    "inputHitPerMillion": 0.005,
    "outputPerMillion": 1.0,
    "timezone": "Asia/Shanghai",
    "tiers": [
      { "from": "09:00", "to": "12:00", "multiplier": 2 },
      { "from": "14:00", "to": "18:00", "multiplier": 2 }
    ]
  }
  ```

  写错即告警并丢弃（非法 `HH:MM`、`from === to` 空窗口、`multiplier <= 0`、非法时区）——绝不静默按错价算。

- **长度档（`lengthTiers`，2026-11-29 新增，P-A）**：网关 `billing_expr` 的另一个正交维度 —— `len <= 272000 ? 常规价 : 超长价`（`gpt-6.1-sol`）。**方向与分时档位相反**：`base` 是**条件成立**的分支（`len <= N`，常规价），`lengthTiers[].aboveTokens = N`，只在 `promptTokens > N` 时覆盖 base。这样只写基础价的旧配置行为逐位不变，也不会因为缺档位突然改价。

  ```json
  "pricing": {
    "currency": "USD",
    "inputMissPerMillion": 0.5,
    "inputHitPerMillion": 0.025,
    "outputPerMillion": 2.5,
    "cacheWritePerMillion": 0.625,
    "lengthTiers": [
      { "aboveTokens": 272000, "inputMissPerMillion": 1, "inputHitPerMillion": 0.05, "outputPerMillion": 3.75, "cacheWritePerMillion": 1.25 }
    ]
  }
  ```

  （这就是 `gpt-6.1-sol` 在 `settings` 里那组价的完整写法；`unit` 标定出的 0.49996 与 0.5 的差就在 `pricing` 的 1e-3 遮蔽容差内，不影响这里的定价。）

  | 设计点 | 取舍 |
  |---|---|
  | 档位存**四档单价**而不是 `multiplier` | `len` 两段的分支系数**不是统一倍数**（`gpt`：miss×2、hit×2、out×1.5、write×2），用倍率表达会把输出价算错 |
  | 档位缺省字段 | 跟**生效的那一档**走：缺 `inputHitPerMillion` → 按**本档** `inputMissPerMillion` 计，缺 `cacheWritePerMillion` → 0。**不回落 base**（否则 miss 用档位价、hit 用 base 价，与 `isSamePricing` 的等价判定打架；2026-11-29 修正）|
  | 边界 | 严格大于：272000 落 base、272001 才落档位。`len < N` 归一化为 `aboveTokens = N-1` |
  | prompt 长度 | = `usageBuckets.ts#promptTokensOf`（miss + hit + 去重后的 creation），与计价同口径，历史镜像记录不会双算 |
  | 与分时档位 | 正交：先按长度选出四档单价，再乘分时倍率（`pricing-tiers.ts#resolvePricingRates` / `#resolvePricingMultiplier`）|
  | 长度未知 | 回落 base（不拿假长度选贵档）|
  | 多档 / 写错 | 多档取「跨越的最后一个阈值」，与数组顺序无关；`aboveTokens` 非整数/负数、缺必填价、阈值重复 → 逐项丢弃并告警 |
  | 解析 | 只认 `len <= N` / `len < N` 两种方向；`len > N`（常规价落在偏贵一侧）、三档以上、`len` 与 `hour()` 混写 → `unsupported`，不猜 |
  | 回放 | `pricing:verify` 用**账单自己的** `prompt_tokens` 选档，所以档位判错会直接变成 `mismatch` |
- **价目来源（2026-11-23 新增，接口取价）**：优先级是**网关价格快照 → `settings.pricing` → 无价（成本 0）**。快照由 `bun run pricing:sync` 生成，模拟见 `docs/2026-11-23-gateway-pricing-design.md`：

  ```
  USD/百万 token = 系数 × group_ratio × unit(billing_mode) × 2      // 2 = 1e6 / 500000
  ```

  | 组成 | 来源 |
  |---|---|
  | 系数 | `/api/pricing` 的 `billing_expr` 两分支（条件=峰、else=谷）/ `ratio_config` 的 `model_ratio` 等 |
  | `group_ratio` | `ratio_config.group_ratio`，组名取自账单 `use_group`（本令牌 `deepseek` = 0.25）|
  | `unit` | **从账单学**：`(quota / raw_cost) ÷ group_ratio`，按 `billing_mode` 取中位；实测 `tiered_expr` = 0.5、经典倍率 = 1.0 |

  `unit` 是转售方在 `tiered_expr` 路径上叠加的折扣计价（官方 API 没有，接口也不给），所以不写死；快照里记录 `unit` 与样本数，偏离时由 `pricing:verify` 发现而不是静默改价。运行时**不做网络调用**（`getModelCosts` 是同步热路径）。快照按 **settings 里的 provider 名**查（`resolveActiveProviderName()`）——不能拿 `adapter.providerName`，那是常量 `'OpenAI Compatible'`，会与文件名永远不匹配。已知缺口：`gpt-6.1-sol` 分组映射不到（`enable_groups` 是 `["2","16"]`，对不到组名）→ 不进快照，走 `settings.pricing` 兜底；`unit` 缺样本时按 mode 取实测默认（`ratio` 1.0），**不跨 mode 借**（会稳定差 2 倍）。`len` 分档已支持（2026-11-29，见下「长度档」），`enable_groups` 仍读不到。

- **校验失败即丢弃并告警**：缺少必填项、负数、非数字 → 整块 `pricing` 被忽略并 `console.warn`；未知键/非法 `currency` 只丢该键。避免"配置写错 → 静默按 0 计价"。
- **计价口径**：OpenAI 路径的 unified usage 已把 `prompt_tokens` 拆成 miss（`inputTokens`）+ hit（`cacheReadTokens`）+ creation，因此 `calculateUSDCost` 直接用：`miss×inputMiss + hit×inputHit + creation×cacheWrite + output×output`。流式（`message_delta`）与非流式（fallback）两条路径都会记账。
- **仍是估算**：这是客户端按配置费率算的**估算值（E2 级）**，不是网关账单（E3）。数值正确性依赖费率与 usage 口径都经过核对。
- **2026-11-23 费率已由 E3 核对（§4.10）**：目标网关的实际有效价为 `inputMiss 0.25`、`inputHit 0.005`、`output 1.0`，**单位为 USD**；上面示例把它标成 `CNY` 会让显示金额高估一个汇率倍数。按账单应写：

  ```json
  "adapterConfig": {
    "pricing": { "currency": "USD", "inputMissPerMillion": 0.25, "inputHitPerMillion": 0.005, "outputPerMillion": 1.0 }
  }
  ```

  核对方式：把 `statusLine` 的累计成本与 `bun run billing:gateway` 同时段 `quota/500000` 对比，量级应一致（残余差异来自取整与档位切换）。
- **已对账（2026-11-23，E2 ↔ E3）**：用本仓库的 print 模式跑真实请求，取 `--output-format json` 的 `total_cost_usd` 与同一请求的网关账单对比：

  | 场景 | 应用自报 | 网关账单 | 偏差 |
  |---|---|---|---|
  | 全未命中（36,505 miss / out 2）| $0.00912825 | `quota 4564` = $0.009128 | 0.003% |
  | 高命中（2,969 miss + 33,536 hit / out 46）| $0.00095593 | `quota 478` = $0.000956 | 0.007% |

  差异量级正是 `quota` 取整（1 quota = $0.000002），因此**客户端成本估算与账单同口径**；命中那一次相比全未命中省下 **89.6%**，与 1:50 的价格比一致。复现：

  ```bash
  bun run ./src/entrypoints/cli.tsx -p "reply with the single word: ok" --output-format json
  bun run billing:gateway --page-size 5   # 找 prompt 位数匹配的那条，quota/500000
  ```
- **对外契约**：`statusLine` JSON 的 `cost.total_cost_usd` 数值口径 = 配置币种，另附 `total_cost_currency`（缺省 `USD`）；设置页与 `/cost` 输出的符号跟随币种。
- **价目漂移会被回放抓出来（P2，2026-11-23）**：快照的价是「接口系数 × 分组 × 折扣层(`unit`)」算的，任一层变了都不会有通知，所以用 `scripts/gateway-pricing-verify.ts#verifyBills` 拿最近 100 条真实账单回放：逐分量比单价、端到端比 `quota`（容差 0.5%，下限 1 quota）。只读接口、不发模型请求；不一致时 `bun run pricing:verify` 退出码 1。实测 100 条：**99 ok / 0 mismatch / 1 undecodable**（那条是网关早期没写 `price` 字段的老记录；2026-11-28 窗口滑动后复跑为 ok 100 / 0 mismatch / 0 undecodable）。离线回归用脱敏 fixture 固定，共 `tests/scripts/gateway-pricing-verify.test.ts` 21 例 + `tests/scripts/gateway-api.test.ts` 15 例；三个取价/核对脚本共用 `scripts/gateway-api.ts#readProviderTarget`，令牌只进请求头。
- **标定即回放（2026-11-23）**：`scripts/gateway-pricing.ts#buildModel` 生成快照后，**写盘前**用同一次拉到的账单回放自检（多花 0 次网络请求）。解析器算错系数、`unit` 学错 `billing_mode` 这类错误会直接退出码 1 且不落盘——落一个算不出账的价格比不落更糟。取价链本身由真实 fixture 固化为 `tests/scripts/gateway-pricing.test.ts`（12 例：`billing_expr` → 谷价 base + 峰时 ×2、glm 经典倍率 → $0.20/$0.0575/$0.70、回放 0 mismatch）。
- **价目可见性（P4/P5，2026-11-23）**：来源做成开关（`adapterConfig.pricingSource`，默认 `"snapshot"`，`"config"` 跳过快照）；三种「静默」改成提示一次：配置价被快照遮蔽（**只在价真的不同时**）、快照 >7 天未刷新（不失效）、两处都没价（成本 0 + 下一步）。遮蔽判定的容差 1e-3 有实测依据：同一组价在配置里是 `0.25/0.005/1.0`、快照里是 `0.249998/0.005/0.999993`（相对差 8e-6），来源是 `unit` 学自 `quota/raw_cost` 中位数而 `quota` 是**取整值**（单条上限 `0.5/quota`，实测 1e-5~2e-3），加 6 位存储舍入；fp64 精度 2.2e-16 与之差 **10 个数量级**，所以不能用「精确相等」判遮蔽。真实请求验证：35,465 miss 一轮 `total_cost_usd = 0.008873299`，按快照价复算 8873.30e-6、按配置价复算 8873.37e-6 → 与快照完全吐合，且 stderr 无提示。
- **provider 改名会让快照静默失效（P6，2026-11-28）**：快照文件名与 `getModelCosts` 的查找键都是 **settings 里的 provider 名**，本机把 `keketoken` 改名成 `deepseek` 后，`keketoken.json` 无人引用、`deepseek` 无文件 → 成本静默显示 0（价格链断掉，比错价更难发现）。同时两个脚本把默认 provider 写死成 `keketoken`，`bun run pricing:verify` 直接报「settings 里没有 provider」。已修：`scripts/gateway-api.ts#resolveProviderName` 按 `--provider` > `settings.activeProvider` > 第一个 provider 解析；`--provider deepseek` 重新标定（sync 回放 100 ok / verify 100 ok），失效的 `keketoken.json` 已删除。真实请求 `total_cost_usd = 0.00938949878`，按快照价回算（37205×0.24998 + 89×0.99992）逐位相同，stderr 无任何 `[cost]` 提示。
- **节假日日历层：已评估，决定不做（2026-11-28）**：`billing_expr` 里只有 `hour()` 条件；把 `/api/pricing` 9434 字节的所有键实测一遍，没有 holiday/calendar/weekend 任何日历字段，`/api/ratio_config` 同样没有。唯一带档位信息的是**账单**的 `matched_tier` / `content`（如「阶梯计费，命中档位 offpeak」），但它是请求完成后才有的记录，不能用于事前显示；运行时也不改成逐次调接口（`getModelCosts` 是同步热路径）。**接受偏差**：法定节假日落在 `09:00–12:00` / `14:00–18:00` 时显示高估约 1 倍，其余时间全对。若将来要接，最小路径是配置 `offpeakDates` 日期数组并抄进快照（`pricing:verify` 顺带成为这项规则的检验器），不内置日期表、不识别调休上班日。

### 7.2 压缩决策：先离线评估，不按简化公式自动触发

只有目标 provider 的缓存语义、命中字段和价格均经实测确认后，才评估自动盈亏决策。完整成本至少包含压缩前后正常请求的实际输入/缓存/输出费用、摘要请求输入和输出费用、失败重试/工具调用费用，以及压缩后请求的实际缓存命中变化。不得假定压缩后全部 miss、未来每轮全部 hit。

初期用 A/B 或离线账单重放评估，不把简化的 `shouldCompactNow` 接入生产。若后续实现预测模型，输入需区分实报与估算 usage、表达剩余轮数预测的不确定性，并在数据不足时回退现有压缩策略。

### 7.3 验收

同一段会话做 A/B，对比现有压缩策略与候选策略的完整账单成本，包含压缩调用、后续请求、重试和输出费用；同步记录服务端明确上报的缓存用量、字段缺失率和预测误差。样本量和口径不足以支持结论时，不启用自动决策。

---

## 8. Plan B：网关问题的应对

P0 是闸门。若判出网关问题，按以下分支处理：

| 情形 | 方案 | 成本 |
|---|---|---|
| **B-1** 不转发缓存字段 | 换官方端点（`settings.example.json` 中已有 `https://api.deepseek.com/anthropic`），或自建薄代理透传 usage | 低 |
| **B-2** 仅部分转发 | 已支持 `usageCacheFields` 自定义探测路径，逐个试探 | 极低 |
| **B-3** 网关改变/重排请求内容 | 先比较客户端最终 wire 与网关可提供的上游请求日志；客户端 canonical 序列化只能保证本地发出形态稳定，不能抵消网关端重排/插入。要求网关提供透传/会话亲和能力，否则评估更换网关 | 视网关能力 |
| **B-4** 多上游轮询 / 负载均衡 | 询问网关是否支持 session affinity 或 `prompt_cache_key`；不支持则换网关 | 低（换网关）|

---

## 9. 风险登记册

| 风险 | 影响 | 缓解 |
|---|---|---|
| 比较基线被并发请求污染（主线程 / subagent / 压缩 fork 交替） | 把无关请求报成“前缀断裂”，得出错误结论 | 已按会话+agent 血缘隔离，且条数变少视为 `rebaselined`（§4.3）；回归用例：`tests/services/api/cacheObservation.test.ts#keeps concurrent agent lineages independent` |
| `tests/setup.ts` 把 `feature()` 写成恒定 `false` | "测试全绿"是假绿 | 已提供 `tests/helpers/features.ts#withFeatures([...], fn)`（带用例）|
| 修改工具排序或序列化行为 | 会改变请求 payload，污染观测 | 本阶段只观测，不改变请求 payload |
| reasoning-only assistant 消息**默认被丢弃** | DeepSeek V4 多轮可能异常；且丢少内容会影响前缀 | 受 `assistantReasoningPassthrough` 控制（默认 false）；按 provider 显式开启并加 wire 快照 |
| OpenAI-compatible 服务端缓存语义未知 | 错误推导前缀策略或成本 | 作为 provider/model 级待验证假设；通过控制变量请求和账单核对后再采用 |
| verbose 诊断数据可能包含敏感信息 | prompt/代码或密钥被落盘 | 默认只存脱敏统计；原文需显式授权、访问控制、脱敏和期限清理 |
| 逐消息哈希碰撞漏报 | 把“变了”读成“没变” | 差异定位以哈希为准；需要零风险时改规范化 JSON 全量比较（§4.3）|
| ~~`tsc --noEmit` 1953 错误~~ | 已失效 | 2026-11-21 实测 0 错误，`bun run typecheck` 可直接作门禁 |
| ~~`reasoningEffortMap` 映射错位~~ | 已修复 | 现为 `low→low / medium→medium / high→high / max→high`（`openai-adapter.ts#DEFAULT_REASONING_EFFORT_MAP`），旧四档下移即 issue #7 |

---

## 10. 验收状态

| # | 断言 | 手段 | 阶段 |
|---|---|---|---|
| **A0** | 会话级前缀比较可用，且区分 append-only / 断裂 / 重建 | 单测：追加、就地改写、条数变少、并发 agent 血缘隔离、截断告警 | ✅ 完成（2026-11-21）|
| **A1** | 真实网关 usage 字段及计费口径得到验证；证据不足时标为未确认 | **E3 已取得**：`GET /api/log/token` 逐请求账单（`quota`/`raw_cost`/`cache_tokens`/价格字段），100 条公式复算零误差；命中:未命中 = 1:50，500000 quota = $1，offpeak 倍率 0.125 —— 工具 `bun run billing:gateway`，回归 `tests/gateway-billing.test.ts` | ✅ 完成（2026-11-23）|
| **A2** | adapter 请求对象与 usage 观测覆盖流式/非流式路径，不改变请求；E0 可与 E1 wire body 自动对齐 | 定向单测 + `align-cache-obs-trace` 实测 164/164 hash 与 usage 全部一致（流式）；**2026-11-28 非流式实测闭环**：`bun run probe:nonstreaming` 一条真实请求，E0 `requestHash` 与 E1 `wireHash` **64 位全等**、`source=non-stream`、trace 1 request + 1 response（样本 `tests/fixtures/nonstreaming/`） | ✅ 完成（2026-11-28）|
| **A3** | 未经批准的原始请求正文不会由观测器保留或落盘 | 观测器测试与实现检查 | ✅ 观测器只保留脱敏摘要；opt-in trace 含完整 prompt，须按敏感数据处理 |
| **A4** | 文档引用的代码锚点不漂移 | `tests/docs/plan-anchors.test.ts` 逐个校验 `路径#符号` | ✅ 新增 |
| **A5** | provider 价格表可配置并进入成本计算（含 per-model 覆盖、非法配置告警、币种显示） | `registry-pricing` / `modelCost.pricing` 单测；anthropic 路径行为不变；**2026-11-23 与网关逐请求账单对账两例**（全 miss / 高 hit，偏差 ≤0.007% = quota 取整）；价目可由 `bun run pricing:sync` 从接口生成（快照优先、配置兜底） | ✅ 完成（不再是纯估算，已与账单同口径） |
| **A6** | PTL 与媒体超限在真实 queryLoop 中逐分支可验证（扣留、单次恢复、露出、取消） | `tests/query/queryLoop.recovery.test.ts`（12 例，注入 `deps`；判定函数用真件）+ `tests/helpers/queryLoop.ts` | ✅ 完成（2026-11-28）|
| P1+ | 前缀优化、超限恢复和成本决策另行定范围及验收 | — | 未启动 |

---

## 11. 当前阶段范围与非目标

| 项 | 本阶段处理方式 |
|---|---|
| `src/services/api/cacheObservation.ts` | 请求对象哈希 + 按会话/agent 血缘的逐条前缀比较 + usage 字段记录；debug 开启时写脱敏摘要；不保存原始正文。**不做**跨进程/跨实例比较（无可信基线）|
| `/cache` 命令、statusLine 和 settings 配置 | 不做；实验后按需单独评审 |
| pruner | 不做；见 §6.3，另行设计评审（reactive compact 已于 2026-11-28 整条删除、provider 错误分类已实现，见 §6.1/§6.2；413 有 `tryCompactForOverflow` 兜底）|
| `cached microcompact`、`context collapse`、`snip` | 不在本阶段范围 |
| 成本自动决策 | 不做；先确认 usage 口径并基于完整账单评估（§7.2）|
| provider 定价配置 | **已做**：`adapterConfig.pricing` / `models.<id>.pricing`（§7.1）；成本为客户端估算，不等于账单 |
| 改动工具排序或序列化行为 | 不做；本阶段只观测，不改变请求 payload |
| 原始 prompt/payload 落盘 | 不做；如未来确需，需单独处理授权、脱敏、访问和清理策略 |


---

## 12. 当前交付物与维护范围

P0 观测器、adapter 接线、分析器和定向测试已实现。后续缓存实验方法、数据、结论与待办统一维护在本方案文档，不另建实验说明文档。


- `src/services/api/cacheObservation.ts`：请求对象哈希、按会话/agent 血缘的逐条前缀比较、usage 字段摘要；不保存请求正文。
- `src/query/mediaRecovery.ts` + `src/query.ts` 接线：媒体超限 strip-retry（扣留 → 剥离 image/document → 重试一次 → 仍失败则带错误结束）。测试 `tests/query/mediaRecovery.test.ts`（单元）+ `tests/query/queryLoop.recovery.test.ts`（端到端）。
- `src/services/api/protocol/openai-adapter.ts`：在流式与非流式路径的 SDK 调用前观测 adapter 请求对象，并在 usage 解析处记录字段来源；E1 wire body 由 trace 提供。
- `tests/services/api/cacheObservation.test.ts`（前缀语义 + 血缘隔离 + 脱敏）、`tests/analyze-cache-obs.test.ts`（含旧日志兼容）、`tests/helpers/features.test.ts`（`withFeatures`）、`tests/docs/plan-anchors.test.ts`（文档锚点）。
- `tests/query/queryLoop.recovery.test.ts` + `tests/helpers/queryLoop.ts`（2026-11-28）：queryLoop 端到端，PTL 与媒体恢复逐分支；判定函数（`errors.ts`、`stripImagesFromMessages`、`mediaRecovery.ts`、`overflowRecovery.ts`）全部用真件，只注入 `deps` 与两侧副作用，避免测试只证明 fake 与 fake 一致。
- 脱敏 debug 摘要（§4.9）：`api: cache-obs request|usage` 行，包含 requestId / 血缘哈希 / comparisonStatus / usage 计数，不含原始请求正文。
- `scripts/analyze-cache-obs.ts` + `bun run analyze-cache-obs <日志>`：日志→对照表，含判定结论、`prefixTruncated` / `rebaselined` / 旧日志兼容告警。
- `scripts/probe-nonstreaming.ts` + `bun run probe:nonstreaming`（2026-11-28）：非流式实测（真实 adapter + trace），产物 `tests/fixtures/nonstreaming/`；回归 `tests/scripts/probe-nonstreaming.test.ts`（8 例：接受响应 / 同血缘第二次请求的比较 / 上游 400 / 网络失败 / dry-run 计划 / 报告格式）。
- `scripts/align-cache-obs-trace.ts` + `bun run align-cache-obs-trace`：E0↔E1 对齐（hash 配对 + usage 逐字段校验 + 缺口/损坏行告警）。
- `src/services/trace/traceStore.ts`：追加前的残行保护（`#needsLeadingNewline`）、`#repairTraceFile` / `#salvageTraceRecords`，CLI 入口 `trace repair`。
- `tests/align-cache-obs-trace.test.ts`、`tests/services/trace/traceStore.append-repair.test.ts`。
- `adapterConfig.pricing`（`src/services/api/protocol/openai-adapter.ts#getPricing`、`registry.ts#narrowPricing`）→ `src/utils/modelCost.ts#pricingToModelCosts` → `cost-tracker` 成本与币种符号；测试 `tests/services/api/protocol/registry-pricing.test.ts`、`tests/utils/modelCost.pricing.test.ts`。
- 长度档（P-A，2026-11-29）：`src/services/api/protocol/types.ts#PricingLengthTier` → `billing-expr.ts#parseBillingExpr`（`dimension: 'len'`）→ `gateway-pricing.ts#buildModel`（`base` + `lengthTiers`）→ `pricing-snapshot.ts#parseSnapshot` / `registry.ts#narrowPricing`（校验）→ `pricing-tiers.ts#selectLengthTier`、`pricing-tiers.ts#resolvePricingRates`（求值，与分时倍率正交）→ `modelCost.ts#getModelCosts`（prompt 长度取 `src/utils/usageBuckets.ts#promptTokensOf`）；回放侧在 `scripts/gateway-pricing-verify.ts`（用账单自己的 `prompt_tokens` 选档）。
- 价目快照（接口取价）：`scripts/gateway-pricing.ts`（`bun run pricing:sync`）→ `~/.claude/pricing-cache/<provider>.json` → `src/services/api/protocol/pricing-snapshot.ts#snapshotAdapterPricing` → `getModelCosts` 优先取；表达式解析在 `src/services/api/protocol/billing-expr.ts#parseBillingExpr`，分时倍率求值在 `src/services/api/protocol/pricing-tiers.ts#resolvePricingMultiplier`。
- 本文档是缓存观测、实验结果和后续待办的唯一维护位置；不再维护独立的 P0 缓存实验文档。

`/cache` UI、provider 错误 fixture、压缩实现、配置项和成本决策均不属于本阶段交付物。

---

## 附录 A：原生缺陷修复三步法

逆向恢复的项目，补功能不能靠猜。固定流程如下。

### 第 1 步：契约点枚举（机械操作）

```bash
# 找出所有因 stub 而"能编译但静默 no-op"的契约
grep -rn "require('\.\./services/compact/" --include="*.ts" --include="*.tsx" src

# 关键：as unknown as 是"实现没了、留个洞"的标记
grep -rn "as unknown as typeof import" --include="*.ts" src
```

已知落点（2026-11-21 实测输出，不要手抄，重跑命令即可）：

```text
src/query.ts                   contextCollapse（CONTEXT_COLLAPSE 三元）
src/components/Message.tsx:252,255,259  snipProjection / snipCompact / SnipBoundaryMessage
src/components/permissions/PermissionRequest.tsx:36-40  ReviewArtifact / Workflow / Monitor 工具
```

> 2026-11-28 更新：`query.ts` 与 `commands/compact/compact.ts` 里的 `reactiveCompact` 替身已整条删除（`REACTIVE_COMPACT` 从不在 `fullExperimentalFeatures` 里，那些 `?.` 门控恒为 false，属假门控，见 §6.1）。

注意两种不同形态：

- `as unknown as typeof import(...)`：模块级替身，通常带 `feature('X') ? ... : null`；
- `null as unknown as Tool`：单个导出替身，`src/tools.ts#SnipTool` 即此形。
- `require('../../services/...') as typeof import(...)`：惰性 require 的 gate 形式（`src/utils/messages.ts`、`src/utils/attachments.ts`）。

### 第 2 步：从调用点反推契约

每个 stub 产出下表，**不许从注释或想象出发**：

| 项 | 从哪读出来 |
|---|---|
| 入参形状 | 调用点的实参 |
| 返回值形状 | 调用点解构的字段（如 `snipResult.tokensFreed` → 必须存在 `tokensFreed`）|
| 副作用 | 调用点前后是否 `yield`、是否写 store |
| 启用条件 | 相邻的 `feature('X')` 与 `isEnabled()` |
| 幂等 / 顺序要求 | 注释中的 "must agree" / "must stay in sync" |

### 第 3 步：实现 + 行为级测试

`tests/setup.ts` 把 `feature()` 写死 `false`，因此新代码写完测试仍然全绿——**绿是假的**。逃生通道已落地：`tests/helpers/features.ts#withFeatures`（带用例 `tests/helpers/features.test.ts`）。

```ts
// tests/helpers/features.ts（已实现）
export async function withFeatures<T>(names: readonly string[], fn: () => T | Promise<T>): Promise<T> {
  const { feature } = await import('bun:bundle')
  const mocked = vi.mocked(feature)
  const previous = mocked.getMockImplementation()
  mocked.mockImplementation((name: string) => names.includes(name))
  try {
    return await fn()
  } finally {
    mocked.mockImplementation(previous ?? (() => false))  // 必须回落到 false，否则泄漏到后续用例
  }
}
```

新代码的验证要求：feature-开路径至少一个行为级用例（不只是“能导入”）。

### 三个层次的可行性

| 层次 | 内容 | 结论 |
|---|---|---|
| **A 直接补** | `reactiveCompact` 的**媒体剥离**（缺口 1/4）+ provider 错误分类 | ✅ 媒体剥离已完成（2026-11-23，实现落在 `src/query/mediaRecovery.ts`，未改 `reactiveCompact`）；provider 错误分类仍等真实超限样本 |
| **B 需先解 gate** | `HISTORY_SNIP`（新建 SnipTool + 加入 `fullExperimentalFeatures` + 处理 `[id:]` 标签打穿 VCR 夹具）| ⚠️ 中，400–700 行 |
| **C 放弃** | `context collapse`、`cached microcompact` | ❌ 性价比最低 / 需服务端 cache_edits 支持 |

---

## 附录 B：关键代码位置索引

> 本表统一用 `路径#符号` 形式代替行号（行号会随提交漂移）。`tests/docs/plan-anchors.test.ts` 会逐个校验这些锚点是否存在；新增或重命名符号时该用例会红，请同步本表。
> 临时定位：`rg -n "符号名" 路径`。

### 缓存与协议

| 主题 | 位置 |
|---|---|
| OpenAI adapter 能力声明 `defaultTrue` | `src/services/api/protocol/openai-adapter.ts#defaultTrue` |
| Anthropic adapter 全能力 | `src/services/api/protocol/anthropic-adapter.ts#supports` |
| 缓存字段默认探测表 | `src/services/api/protocol/openai-adapter.ts#DEFAULT_USAGE_CACHE_FIELDS` |
| usage → cacheRead 映射 | `src/services/api/protocol/openai-adapter.ts#toUsage` |
| `reasoning_content` 回传（默认关）| `src/services/api/protocol/openai-adapter.ts#assistantReasoningPassthrough` |
| effort → reasoning_effort 映射（已修为恒等）| `src/services/api/protocol/openai-adapter.ts#DEFAULT_REASONING_EFFORT_MAP` |
| 缓存打破检测调用 | `src/services/api/claude.ts#checkResponseForCacheBreak`、`src/services/api/claude.ts#recordPromptState` |
| `cache_control` 断点策略（仅 Anthropic 生效）| `src/services/api/claude.ts#getCacheControl` |
| 1h TTL 与 session 冻结 | `src/services/api/claude.ts#should1hCacheTTL` |
| `isAnthropic` 门控清单 | `src/services/api/claude.ts#isAnthropic` |
| P0 观测器与血缘比较 | `src/services/api/cacheObservation.ts#observeRequest`、`src/services/api/cacheObservation.ts#lineageKey` |
| usage → cost-tracker | `src/cost-tracker.ts#addToTotalSessionCost` |
| E1 wire 留存（trace）| `src/services/trace/traceRecorder.ts#RAW_BODY_MAX_CHARS` |

### 压缩

| 主题 | 位置 |
|---|---|
| 自动压缩阈值 | `src/services/compact/autoCompact.ts#getAutoCompactThreshold` |
| 有效窗口计算 | `src/services/compact/autoCompact.ts#getEffectiveContextWindowSize` |
| 熔断状态 | `src/services/compact/autoCompact.ts#MAX_CONSECUTIVE_AUTOCOMPACT_FAILURES` |
| microcompact 现状 | `src/services/compact/microCompact.ts#microcompactMessages` |
| 时间触发配置（默认关）| `src/services/compact/timeBasedMCConfig.ts#getTimeBasedMCConfig` |
| cached MC 配置（硬编码关）| `src/services/compact/cachedMCConfig.ts#getCachedMCConfig` |
| 摘要 prompt 与 cache-safe fork | `src/services/compact/prompt.ts#getCompactPrompt` |
| 413 溢出兜底（已存在）| `src/query.ts#tryCompactForOverflow`、`src/query/overflowRecovery.ts#tryCompactForOverflow` |
| 媒体 strip-retry | `src/query/mediaRecovery.ts#tryStripMediaForOverflow`、`src/query/mediaRecovery.ts#countMediaBlocks` |
| 媒体超限判定（消息级）| `src/services/api/errors.ts#isMediaSizeErrorMessage` |
| 媒体剥离实现 | `src/services/compact/compact.ts#stripImagesFromMessages` |
| 媒体重试状态转移 | `src/query/transitions.ts#Continue` |
| PTL 恢复接入点 | `src/query.ts#isWithheld413`、`src/query/overflowRecovery.ts#tryCompactForOverflow` |
| `reactiveCompact`（已删除）| 2026-11-28 整条移除，见 §6.1 |

### 工程约束

| 主题 | 位置 |
|---|---|
| `defaultFeatures = []` | `scripts/build.ts#defaultFeatures` |
| provider 错误样本探针 | `scripts/probe-provider-errors.ts#buildProbeScenarios`、`scripts/probe-provider-errors.ts#summarizeProbeResponse` |
| `fullExperimentalFeatures` 列表 | `scripts/build.ts#fullExperimentalFeatures` |
| Node 构建的 feature 实现 | `scripts/build-node.ts#feature` |
| 测试中 `feature()` 恒 false | `tests/setup.ts#vi.mock` |
| feature 逃生通道 | `tests/helpers/features.ts#withFeatures` |
| 调试日志出口 | `src/utils/debug.ts#logForDebugging` |
| 日志脱敏 | `src/utils/logRedaction.ts` |
| E0↔E1 对齐器 | `scripts/align-cache-obs-trace.ts#alignObservations` |
| trace 残行保护 / 修复 | `src/services/trace/traceStore.ts#needsLeadingNewline`、`src/services/trace/traceStore.ts#repairTraceFile`、`src/services/trace/traceStore.ts#salvageTraceRecords` |
| `trace repair` CLI | `src/services/trace/traceCommands.ts#traceRepairCmd` |
| provider 价格表类型 | `src/services/api/protocol/types.ts#AdapterPricing` |
| 价目快照（接口取价） | `src/services/api/protocol/pricing-snapshot.ts#snapshotAdapterPricing`、`src/services/api/protocol/pricing-snapshot.ts#parseSnapshot` |
| 分档表达式解析 | `src/services/api/protocol/billing-expr.ts#parseBillingExpr` |
| 价目快照生成 | `scripts/gateway-pricing.ts#buildModel`、`scripts/gateway-pricing.ts#learnUnits` |
| 分时倍率求值 | `src/services/api/protocol/pricing-tiers.ts#resolvePricingMultiplier` |
| 长度档（`len`）求值 | `src/services/api/protocol/pricing-tiers.ts#selectLengthTier`、`src/services/api/protocol/pricing-tiers.ts#resolvePricingRates` |
| 长度档类型 | `src/services/api/protocol/types.ts#PricingLengthTier` |
| prompt 长度（选档口径）| `src/utils/usageBuckets.ts#promptTokensOf` |
| provider 错误语义分类 | `src/services/api/protocol/error-classify.ts#classifyProviderError` |
| 上游错误码读取 | `src/services/api/errors.ts#getProviderErrorCode` |
| 网关逐请求账单（E3）| `scripts/gateway-billing.ts#summarizeBills`、`scripts/gateway-billing.ts#decodeBillRecord` |
| 价格表解析 / per-model 覆盖 | `src/services/api/protocol/openai-adapter.ts#getPricing`、`src/services/api/protocol/registry.ts#narrowPricing` |
| 价格表 → 成本 | `src/utils/modelCost.ts#pricingToModelCosts`、`src/utils/modelCost.ts#getCostCurrencySymbol` |

---

## 后续待办与优先级（2026-11-28 起）

> 本节是本文档唯一维护的待办清单。缓存因果类（前缀优化、命中规则验证）按已定范围**暂停**，其余项按下面顺序推进。

### 状态速览

| 阶段 | 状态 |
|---|---|
| A0 会话级前缀比较 | ✅ 2026-11-21 |
| A1 计费口径（E3 逐请求账单）| ✅ 2026-11-23 |
| A2 流式/非流式观测 + E0↔E1 对齐 | ✅ 2026-11-28（流式 164/164；非流式 1/1，**64 位全等**）|
| A3 原始请求正文不落盘 | ✅ |
| A4 文档锚点不漂移 | ✅ |
| A5 价格表 / 账单对账 | ✅ 2026-11-23 |
| A6 PTL 与媒体恢复的 queryLoop 端到端 | ✅ 2026-11-28 |
| P-A `len` 长度分档（成本不再低估一倍）| ✅ 完成（2026-11-29）：代码 + `typecheck` + 全量 `vitest`（2357 passed / 3 skipped）|
| 缓存因果（命中判定层 / TTL / 跨实例）| ⏸ 暂停（需网关侧缓存与路由日志）|

### 需要拍板（阻塞后续实现）

| # | 决策 | 选项 | 倾向 |
|---|---|---|---|
| **D1** | PTL 口径统一 | A 保持现状（扣留看 `isAutoCompactEnabled()`、恢复不看）／B 恢复也上门（严格尊重 `DISABLE_AUTO_COMPACT`）／C 扣留去门（413 一律静默自救）| **B**：用户显式关闭自动压缩，不该被 413 路径绕过 |
| **D2** | stub 落点处理方式 | 先出一张「落点 + 分类 + 建议动作」清单再批量删/实现；或逐个确认 | 先出清单，避免 40+ 次来回 |

D1 的现状由 `tests/query/queryLoop.recovery.test.ts` 的「auto-compact 关闭时 413 不扣留但仍压缩」锁定；改口径必须同时改测试与 §6.1。

### 建议顺序

| 优先级 | 事项 | 为什么现在做 | 做法 / 落点 | 验收 | 量级 |
|---|---|---|---|---|---|
| ~~**P-A**~~ | ~~`len` 长度分档~~ | ✅ **完成（2026-11-29）**：代码 + 验证（`typecheck` 0 错误、全量 2357 passed）；验证时修掉`resolvePricingRates` 的缺省回落缺陷（见「验证结果」）| `src/services/api/protocol/types.ts#PricingLengthTier` / `src/services/api/protocol/billing-expr.ts#parseBillingExpr` / `src/services/api/protocol/pricing-tiers.ts#resolvePricingRates` | 边界 272000 / 272001 + 与时间档正交 + 缺省值跟本档 + 去掉档位即 `mismatch` | 已完成 |
| **P-B** | 压缩策略离线 A/B | 不预设任何缓存语义，只比端到端账单，**不被「缓存先不做」挡住**；回答「保留尾部到底省不省」——正是当初不敢做前缀优化的同一问题的另一面 | 同一段会话跑「整段摘要」vs「保留尾部摘要」，比 `total_cost_usd` 与网关 `quota` | 两种策略各 ≥3 段样本；记录 quota 差与客户端估算差（容差 0.5%，下限 1 quota）| 1–2 天 |
| **P-C** | stub 落点清理 | `src/` 下 40+ 处 `null as unknown as` 是「能编译但静默 no-op」；纯 UI/提示类可删入口 | 先出分级清单：删入口 / 必须实现 / 单独立项（`HISTORY_SNIP` + `SnipTool` 400–700 行）| 每个落点要么有实现、要么入口消失；typecheck + 全量测试绿 | 分批，按清单 |

### 可选（低风险，随时可插入）

- 锁现状单测：smoosh 幂等、多 thinking 块聚合顺序、wire 快照（§4.8 #4/#7）
- 文档债：`docs/TODO-trace-fixes.md` 结尾的「全仓库 tsc 存在 91 个预存错误」已过期（现在 0 错误）
- 非流式 usage 形状已有 unit 级断言（`tests/services/api/openai-a234.test.ts` 的 `cached_tokens` 用例），**不需要**再补

### 明确不做

- 缓存前缀类全部：网关侧缓存/路由日志、跨进程/跨会话血缘、前缀改写、命中规则因果实验（是暂停，不是否定）
- `CONTEXT_COLLAPSE`、`CACHED_MICROCOMPACT`（§3.3 已判定）
- 节假日/日历计价层（接口无日历字段，§7.1 已决定）

### 验证结果（2026-11-29）

P-A 的验证命令已**全部跑过且通过**：

```bash
bun run typecheck          # 0 错误
bun run vitest run         # 2357 passed / 3 skipped（235/236 文件，1 skipped）
bun run vitest run tests/services/api/protocol tests/utils/modelCost.pricing.test.ts \
  tests/scripts/gateway-pricing.test.ts tests/scripts/gateway-pricing-verify.test.ts tests/docs
                            # 228 passed / 228（定向回归）
```

**验证时抓到一个真实缺陷（已修）**：定向回归里 `tests/utils/modelCost.pricing.test.ts` 的「长度档按 usage 的 prompt 总量判档」红了 ——
`resolvePricingRates`（`src/services/api/protocol/pricing-tiers.ts`）在长度档生效后，把缺省的 `inputHitPerMillion` / `cacheWritePerMillion` **回落到 base**：

| 维度 | 修复前 | 修复后 |
|---|---|---|
| 档位缺 `inputHitPerMillion` | 用 **base** 的 hit（如 0.025）→ miss 1 + hit 0.025 混着算 | 用**本档** miss（10:1 ⇒ hit = 1）|
| 档位缺 `cacheWritePerMillion` | 用 **base** 的 write（0.625）| 用 **0**（不虚增）|

这与三处既有契约都矛盾：`types.ts#PricingLengthTier` 的局部声明、`modelCost.ts#lengthTierKey`／提示文案的 `tier.inputHitPerMillion ?? tier.inputMissPerMillion` 与 `?? 0`、以及同一函数 base 分支的 `?? miss` 行为。后果不只是「显示少一点」：`pricingToModelCosts` 和 `isSamePricing` 会用两套口径算同一份价，而 `isSamePricing` 正是**遮蔽告警**（配置价 vs 快照价）的依据。

修法与回归：`resolvePricingRates` 的缺省值一律跟**生效的那一档**走（base 生效 → base 的缺省；档位生效 → 本档的缺省），base 路径行为逐位不变；新增 `tests/services/api/protocol/pricing-tiers.test.ts` 的「长度档缺 hit/write → 按本档口径补全，不回落 base」。本机
`settings.json` 里 `gpt-6.1-sol` 的档位四档价齐全，**实际成本数字不变**（修复只影响「档位只写了一部分价」这种配置）。

障碍是 pi 的 `bash` 工具解析不到 shell，跟本仓库无关。实测结论与处置：

| 事实 | 证据 |
|---|---|
| `shellPath` 已写进 `~/.pi/agent/settings.json` = `D:\ProSoftWare\Git\bin\bash.exe`，**文件存在** | `ls D:/ProSoftWare/Git/bin` → `bash.exe` / `git.exe` / `sh.exe` |
| 但 `bash` 工具只报 `C:\Program Files\Git\bin\bash.exe` 与 `(x86)` 两个候选 | 工具错误原文（未包含已配置的 `shellPath`）|
| 原因：`shellPath` **只在 pi 启动时读一次**，本机是在配置写入**之前**启动的 | `docs/windows.md` 的解析顺序（1. `shellPath` 2. Program Files 3. PATH）|
| 本会话退路：`powershell` 工具可执行同量命令 | 上述三条验证命令均由 `powershell` 跑出 |
| **2026-11-29 项目级 `.pi/agent/pi-permissions.jsonc` 里 `powershell` 定为 `ask`（不是 allow）** | 该扩展只对 `bash` 做**命令级**通配匹配；其他工具仅按名字匹配，所以 `powershell` 只能整类放行或逐条询问，无法写「只放行 bun/vitest」。实测：`deny` 立即生效（同一条 `Write-Output` 被拦），证明项目层规则确实被读取；`allow` 会静默放行全部命令，故不采用。**安全命令的自动放行只存在于 bash 侧**（`bun run*` / `bun test*` / `bunx*` / `ls*` / `rg*` / `git status*` 等 allow；`rm`/`mv`/`commit`/`push` 仍 ask；`rm -rf` 等 deny）|

**下一步（需人操作）**：重启 pi 后 `bash` 工具即按 `shellPath` 命中，可以用 bash 复跑上面三条命令核对。若重启后仍不行，退路是管理员 PowerShell 建目录联接 `New-Item -ItemType Junction -Path "C:\Program Files\Git" -Target "D:\ProSoftWare\Git"`（命中顺序第 2 条）。

> 结论边界：本次三条命令是**真实执行并检查了退出码与失败用例清单**（不是“看起来绿”）：`vitest` 中途有一次 225 例中 1 例真实失败，定位并修复后才转绿。

### 已完成条目（保留可追溯）

1. **E3 证据（2026-11-23）**：逐请求账单从 `GET /api/log/token` 取得并复核，A1 闭环。仍缺的只是**网关侧缓存/路由日志**（命中判定发生在哪一层、TTL、跨实例共享），已归入「明确不做」。
2. **媒体恢复端到端（2026-11-28）**：`tests/query/queryLoop.recovery.test.ts` 驱动真实 queryLoop（注入 `deps`，判定函数全用真件），覆盖扣留→剥离→重试成功、剥离后再次被拒、本轮无媒体、恢复前取消；PTL 同文件覆盖压缩有/无进展、抛错、二次 413、auto-compact 关闭、blocking-limit 预判。
3. **provider 错误样本（2026-11-23）**：7 个真实样本（`tests/fixtures/provider-errors/`）驱动 `error-classify.ts` 与超长措辞归一化（403 模型权限、图片能力拒绝、真实超长三条边界）。
4. **非流式实测（2026-11-28）**：`bun run probe:nonstreaming`，E0 `requestHash` 与 E1 `wireHash` 64 位全等、`source=non-stream`；样本 `tests/fixtures/nonstreaming/`，回归 `tests/scripts/probe-nonstreaming.test.ts`（8 例）。
5. **P-A `len` 长度分档（2026-11-29，代码 + 验证均完成）**：`gpt-6.1-sol` 超 272k 档的「静默低估一倍」修掉了。改动落在 `types.ts#PricingLengthTier`（`aboveTokens` + 四档单价，**不是**统一倍率——实测 miss×2 / out×1.5）、`billing-expr.ts#parseBillingExpr`（只认 `len <= N` / `len < N`，反向与多档显式 `unsupported`）、`registry.ts#narrowPricing` 与 `pricing-snapshot.ts#parseSnapshot`（坏档位逐项丢弃并告警）、`pricing-tiers.ts#resolvePricingRates`（长度档与分时倍率正交）、`modelCost.ts#getModelCosts`（prompt 长度取 `usageBuckets.ts#promptTokensOf`，与计价同口径）、`gateway-pricing-verify.ts`（用账单自己的 `prompt_tokens` 选档）。回归：`tests/services/api/protocol/{billing-expr,pricing-tiers,registry-pricing,pricing-snapshot}.test.ts`、`tests/utils/modelCost.pricing.test.ts`、`tests/scripts/gateway-pricing.test.ts`（272000 → 常规档 / 272001 → 超长档；把 `lengthTiers` 去掉立刻变 `mismatch`）。注意：这两条回放样本（`tests/fixtures/gateway-pricing/gpt-6.1-sol__len_tier.json`）是**按表达式手工推出**的账单（上游 502/503，拿不到真实账单），验的是链路而不是网关口径。用户侧还需在 `providers.<name>.models.<id>.pricing` 里补 `lengthTiers` 才真正生效。**验证**（2026-11-29）：`typecheck` 0 错误、全量 `vitest` 2357 passed / 3 skipped、定向 228 passed；验证中修掉了 `resolvePricingRates` 在档位生效时把缺省 hit/write 回落到 base 的缺陷（详见「验证结果」）。

没有网关侧缓存/路由日志时，不追加真实长请求，也不启动前缀改写或成本自动决策。
