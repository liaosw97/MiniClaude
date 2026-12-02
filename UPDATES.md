# UPDATES

## 2026-11-29 — `len` 长度分档（P-A）：超长请求不再低估一倍

背景：网关 `GET /api/pricing` 里 `gpt-6.1-sol` 的 `billing_expr` 是按 **prompt 长度**分档的，

```text
len <= 272000 ? tier("0_272k",    p * 2 + c * 10 + cr * 0.1 + cc * 2.5)
              : tier("272k_plus", p * 4 + c * 15 + cr * 0.2 + cc * 5)
```

而 `AdapterPricing` 只有时间维度（`tiers`/`timezone`），解析器对含 `len` 的表达式直接报
`unsupported` → 配置里只能写 `len ≤ 272000` 那一档，**超过 272k 的请求被低估**（miss/hit 差 2 倍，
输出差 1.5 倍）。这是价格链上唯一还存在的「静默算错钱」缺口。

### 关键决定

| 决定 | 理由 |
| --- | --- |
| 档位存**四档单价**，不用 `multiplier` | 这两段系数不是统一倍数（miss×2 / hit×2 / out×1.5 / write×2），用倍率表达会把输出价算错 |
| `base` = **`len <= N` 的常规价**，`lengthTiers[].aboveTokens = N` | 常规价就是用户手里已有的那组数 → 只写基础价的旧配置行为**逐位不变**。注意这与分时档位方向相反（那边 base 是窗口外价），两边都在 `types.ts` 的类型注释里写明 |
| prompt 长度取 `usageBuckets.ts#promptTokensOf` | 与计价同口径（miss + hit + 去重后的 creation），历史双写记录不会双算 |
| 长度未知 / 未配档位 → 回落 base | 不拿假长度选贵档；缺档位不是错价，只是保持旧行为 |
| 只认 `len <= N` / `len < N`，反向与多档 `unsupported` | `len > N` 会让「常规价」落在偏贵一侧，属另一套语义；宁可拒绝也不猜 |

### 落点

| 位置 | 改动 |
| --- | --- |
| `src/services/api/protocol/types.ts` | 新增 `PricingLengthTier`（`aboveTokens` + 四档单价）；`AdapterPricing.lengthTiers?` |
| `src/services/api/protocol/billing-expr.ts` | `dimension: 'len'` 分支：`len <= N`/`len < N` → `aboveTokens`（`<` 归一化为 `N-1`）；`len > N`、三档以上、与 `hour()` 混写显式拒绝 |
| `src/services/api/protocol/pricing-tiers.ts` | `selectLengthTier`（严格大于，多档取跨越的最后一个阈值、与数组顺序无关）+ `resolvePricingRates`（补全 hit/write 缺省）；分时倍率不变，两维调用方相乘 |
| `src/services/api/protocol/registry.ts` | `narrowPricing` 接受 `lengthTiers`；坏档位（`aboveTokens` 非整数/负数、缺 miss/output、阈值重复）逐项丢弃并告警 |
| `src/services/api/protocol/pricing-snapshot.ts` | 快照 `lengthTiers` 校验与透传（旧快照无该字段照常读） |
| `src/utils/modelCost.ts` | `pricingToModelCosts(pricing, multiplier, promptTokens?)`；`getModelCosts` 传 `promptTokensOf(usage)`；`isSamePricing` 把长度档纳入「是否是同一个价」 |
| `scripts/gateway-pricing.ts` | `buildModel` 遇到 `dimension: 'len'` 时输出 `base` + `lengthTiers`（`rest` 分支走档位） |
| `scripts/gateway-pricing-verify.ts` | 回放时用**账单自己的** `prompt_tokens` 选档 → 档位判错直接变 `mismatch` |

### 验证

| 用例 | 断言 |
| --- | --- |
| `tests/services/api/protocol/billing-expr.test.ts` | 真实 `GPT_EXPR` → `base` = `0_272k` 系数、`above` = `272k_plus` 系数、`aboveTokens=272000`；`len < N` → `N-1`；`len > N` / 混写 / 三档 → `unsupported` |
| `tests/services/api/protocol/pricing-tiers.test.ts` | 边界 272000 → base、272001 → 档位；长度未知 → base；多档取最大阈值；四档价各自独立（out 只 ×1.5）；长度档 × 分时倍率互不影响 |
| `tests/utils/modelCost.pricing.test.ts` | 不传 `promptTokens` 与无档位**逐位相等**；272000/272001 的实际成本；镜像残留记录（input=creation）按去重后 300k 选档；档位价 × 分时倍率；`isSamePricing` 对档位/阈值差异判不同 |
| `tests/services/api/protocol/registry-pricing.test.ts` | 合法档位进入适配器；坏项逐项丢弃并告警；阈值重复保留第一个并告警；无序输入按升序输出；非数组整块丢弃；与分时档位共存 |
| `tests/services/api/protocol/pricing-snapshot.test.ts` | 快照档位校验/升序/透传；旧快照无该字段照常读 |
| `tests/scripts/gateway-pricing.test.ts` | `buildModel` 出 `base` + `lengthTiers`（0.5 / 0.025 / 2.5 / 0.625 与档位 1 / 0.05 / 3.75 / 1.25）；272000 与 272001 两条回放 `ok`；**去掉 `lengthTiers` 即 1 mismatch**（就是修复前的样子）|

### 用户侧剩余动作

`gpt-6.1-sol` 的价格在 `~/.claude/settings.json` 的 `providers.<name>.models."gpt-6.1-sol[1m]".pricing`（含不带 `[1m]` 的别名键），**代码改了也还需要在那里补一条**：

```json
"lengthTiers": [
  { "aboveTokens": 272000, "inputMissPerMillion": 1, "inputHitPerMillion": 0.05, "outputPerMillion": 3.75, "cacheWritePerMillion": 1.25 }
]
```

未做：`enable_groups` → 组名的映射（`["2","16"]` 读不到，仍靠用户提供分组）；上游 502/503 拿不到真实账单，所以回放样本是按表达式手工推出的，验的是链路不是网关口径。

### 验证状态：已通过（2026-12-02）

shell 解析问题已解决，下面两条命令已在本机执行并全部通过：

```bash
bun run typecheck                                              # tsc --noEmit，rc=0
bun run vitest run tests/services/api/protocol \
  tests/utils/modelCost.pricing.test.ts \
  tests/scripts/gateway-pricing.test.ts                        # 14 files / 205 tests passed
```

## 2026-11-28 — 历史双写 usage 的读路径归一化（上下文/成本不再翻倍）

现象：续接旧会话时上下文占用翻倍（1M 窗口下 501k 显示 100%，提前触发 auto-compact），成本还按 cacheWrite 单价多算一档。

**取证（`~/.claude/projects` 全量）**：4419 条 `cache_creation_input_tokens > 0` 的记录**全部**满足 `creation === input`，且嵌套 `cache_creation.ephemeral_1h/5m` **都 0**；而 2026-11-25 之后的 1542 条记录里**一条都没有**。当前 adapter 的 `inputTokens = prompt − read − creation`、creation 默认不探测，构造不出该形状 → 这是旧版把 prompt 镜像进 creation 留下的**历史残影**，修的是**续接/回放的读路径**，不是活请求。

判据（两条都满足，见 `src/utils/usageBuckets.ts#isCacheCreationOverlapped`）：

1. `creation` 与 `input` 精确相等且 > 0（Anthropic 合法的 `input=1k / creation=30k` 不受影响）；
2. 嵌套 `cache_creation.ephemeral_1h/5m` 都为 0 —— 真实缓存写入一定会落在其中一项，全 0 才是镜像残影。

为什么需要第 2 条：Anthropic 允许「未命中数恰好等于写入数」，只靠相等会把真实写入抹掉（少算钱、少算上下文）。收紧后用真实数据复核：**2844/2844** 条历史样本仍被正确判为残影，真实写入不再误伤（反向用例已进测试）。

覆盖与补齐：

| 消费点 | 状态 |
| --- | --- |
| `getTokenCountFromUsage` → `tokenCountWithEstimation` → auto-compact 阈值 | ✅（主要症状）|
| `getCurrentUsage` → 状态栏 / `utils/context.ts#calculateContextPercentages` | ✅ |
| `calculateUSDCost`（唯一计价入口，`vcr.ts` 同路） | ✅ |
| `stats.ts` 聚合 | ✅ 抽出 `accumulateModelUsage` 以便直接断言 |
| `forkedAgent.ts` 缓存命中率分母 | ✅ 本次补齐（原直接相加会虚增分母、压低命中率）|
| `services/tokenEstimation.ts` API 计 token | ✅ 本次补齐 |

新增测试 27 例（19 单测 + 8 集成），含**反向**用例（真实写入不被抹掉、`nested` 缺失仍按残影处理）与 stats 聚合断言。`usageAudit` 复用同一判定，不另写一套。

未做：映射边界夹取（`creation = min(creation, prompt − read − input)`）。将来若显式开启 `usageCacheFields.creation`（如 `prompt_cache_write_tokens`），OpenAI 路径不会填嵌套桶，届时需重新评估这条判据。

## 2026-11-28 — 删除 `reactiveCompact` 假门控 + 查询循环端到端用例

背景：计划文档 §6.1 缺口 2「PTL 判定仍挂 stub」。核实后结论与文档描述不同：PTL 的**扣留**根本不依赖 stub（`query.ts` 里是独立的 `isPromptTooLongMessage` + `isAutoCompactEnabled()` 判断），**恢复**也只走 `tryCompactForOverflow`。真正的问题是 `feature('REACTIVE_COMPACT')` 从不在 `scripts/build.ts#fullExperimentalFeatures` 里，因此 `reactiveCompact` 在所有构建里恒为 `null`，`query.ts` / `commands/compact/compact.ts` 里那些 `reactiveCompact?.x` 是**恒 false 的假门控**：看起来在守某条路径，实际什么都没有。

关键决定：**删掉假门控，不补 reactive compact**。补一条真的反应式压缩等于把 PTL/auto-compact 的门控一起打开，而它的增量价值（保留尾部上下文）在拿到网关侧缓存证据前无法量化；媒体恢复已独立实现且收益确定。

| 位置 | 改动 |
| --- | --- |
| `src/query.ts` | 删 `reactiveCompact` 常量；删 blocking-limit 预判里的 `isReactiveCompactEnabled()` 合取；删第三处扣留；恢复路径改为 `let compacted: CompactionResult \| undefined` + `if (isWithheld413 && !hasAttemptedOverflowCompact)`；注释全面改写（不再有“reactive compact”叙述） |
| `src/commands/compact/compact.ts` | 删 `isReactiveOnlyMode()` 分支与整个 `compactViaReactive`（含 4 个只它用的 import） |
| `src/services/compact/autoCompact.ts`、`src/utils/analyzeContext.ts`、`src/components/TokenWarning.tsx` | 删 reactive-only 抑制/显示分支（同样恒 false） |
| `src/services/compact/reactiveCompact.ts` | **删除模块**及 `reactiveCompact.test.ts`、`reactiveCompact.contract.test.ts` |
| 命名 | `hasAttemptedReactiveCompact` → `hasAttemptedOverflowCompact`；`transition.reason: 'reactive_compact_retry'` → `'overflow_compact_retry'`（`src/query/transitions.ts`） |

新增全覆盖端到端用例（计划文档 §6.4 的遗留缺口：媒体恢复只有单元级）：

- `tests/helpers/queryLoop.ts`：最小 `ToolUseContext` + 消息夹具 + `scriptedCallModel` + `collectQuery`。两个坑：`getDefaultAppState()` 在 vitest 下会 `require('../utils/teammate.js')` 失败（`.js` 说明符不解析），故手写最小 `AppState`；`tokenCountWithEstimation` 忽略 `SYNTHETIC_MODEL` 的消息，夹具必须把 `message.model` 设成真实模型名。
- `tests/query/queryLoop.recovery.test.ts`（12 例）：PTL 扣留→压缩有进展→重试成功 / 压缩无 token 进展 → 露出 `prompt_too_long` / 压缩抛错 / 压缩后又 413（单轮只救一次）/ auto-compact 关闭（锁现状）/ 超 blocking limit 预判；媒体：图片剥离→重试成功、PDF 与 `tool_result` 内嵌媒体同样剥离、剥离后再次被拒 → `image_error`、本轮无媒体时不扣留也不剥离、恢复前取消 → `aborted_streaming`；普通 400 不扣留（锁 terminal 现状）。
- 测试口径：`errors.ts` 判定、`stripImagesFromMessages`、`mediaRecovery`、`overflowRecovery` **全部用真件**，只注入 `deps` 与压缩/stop-hook/附件/遥测这些真正的边界——否则测试只证明 fake 与 fake 一致。

一个必须先静态 import `query.js` 的坑：`tests/utils/hooks.ts` 的 mock 工厂里 `importOriginal()` 会先拉起真实 `hooks.ts` → `hooks/execAgentHook.ts` → `query.ts`，让 `query.ts` 绑到**真实** `executeStopFailureHooks`，后续再 import 已拿不到 mock。改成在测试文件顶部静态 `import { query }`（mock 注册先于此执行）即可。

验证：`npx tsc --noEmit` 0 错误；全量 `bun run vitest run` 231 文件 / 2287+12 用例通过（3 skipped）；文档锚点用例同步更新。

**保留的已知口径不一致**（已写进文档 §6.1，用测试锁住）：扣留条件是 `isAutoCompactEnabled()`，恢复条件不看它——`DISABLE_AUTO_COMPACT` 下 413 会先被 yield 给调用方（SDK/UI 视为失败），随后仍会尝试一次溢出压缩。是否统一属产品决策，本次不改语义。

### 同批：非流式路径实测（A2 闭环）

背景：§10 A2 只验过流式样本（164 条 `stream=true`），非流式路径的观测与 trace 从未在本网关跑过。

关键点：`scripts/probe-provider-errors.ts` 用裸 fetch，**绕过 adapter 与观测层**，拿不到 E0/E1，所以另写 `scripts/probe-nonstreaming.ts`：真实 `OpenAICompatibleAdapter.sendNonStreaming` + 真实 `createTraceFetch`，只把上游留给 `fetchFn` 注入点。

实测（2026-11-28，`deepseek-v4.1-flash`，一条 51-token 请求）：

| 断言 | 结果 |
| --- | --- |
| 非流式也产 E0 | `cacheObservation.usages[0].source === 'non-stream'` |
| trace 也录 wire | 1 request + 1 response，请求体 `stream:false` |
| E0 ≡ E1 | `requestHash` 与 `wireHash` **64 位全等** |
| 不泄漏 | trace headers 已脱敏（`Bearer sk-tE...***`）；fixture 无 prompt 正文/密钥 |

**顺带发现（写进文档 §4.9.3）**：同一模型的 usage 字段形状随 `stream` 变——非流式只有 `prompt_tokens_details.cached_tokens`，**没有** `prompt_cache_hit/miss/write_tokens`。所以非流式下 read 侧靠 `cached_tokens` 能拿到，miss/creation 侧不可得，`inputTokens` 只能是 `prompt − hit − creation` 的推算值（正好印证 §3.1 的老限制，现在有真实样本）。

不再补采：同结构重复请求只给另一组数值，不解释命中规则；图片梯度已经验证过“重复采样不出新信息”。

实现：`scripts/probe-nonstreaming.ts`（`openaiBaseURL` / `runNonstreamingProbeOnce` / `writeNonstreamingFixture` / `buildNonstreamPlan` / `formatNonstreamRecord`，默认 dry-run，`--yes` 才发）、`package.json` 增 `probe:nonstreaming`、样本 `tests/fixtures/nonstreaming/`（含 README 说明“这条证明了什么/不证明什么”）。

验证：`tests/scripts/probe-nonstreaming.test.ts` 8 例（接受响应 / 同血缘第二次请求参与前缀比较 / 上游 400 / 网络失败 / dry-run 计划 / 报告格式），全绿；`npx tsc --noEmit` 0 错误。

## 2026-11-23 — 价目改成「从接口取价，配置兜底」

背景：成本显示的单价原先只能手写进 `settings.json` 的 `adapterConfig.pricing`，于是每次网关调价、换组、换档位都要人肉抄一遍，漏抄就静默按旧价显示。三个只读接口其实已经够用：`GET /api/pricing`（`billing_expr` 里峰/谷两分支系数）、`GET /api/ratio_config`（`group_ratio` 与经典倍率）、`GET /api/log/token`（逐请求 `quota`/`raw_cost`，用于标定）。

新增 `bun run pricing:sync`：抓这三个接口 → `~/.claude/pricing-cache/<provider>.json`。运行时 `getModelCosts` 读快照（同步、内存缓存），**不在热路径发网络**；快照里没有该模型才回落到 `settings.pricing`；两处都没有保持 0（不猜）。

| 设计点 | 取舍 |
| --- | --- |
| 计价公式 | `USD/百万 = 系数 × group_ratio × unit(billing_mode) × 2`（`2 = 1e6 / 500000`）|
| `unit` 层 | **从账单学**：`(quota / raw_cost) ÷ group_ratio`，按 `billing_mode` 取中位（实测 `tiered_expr` 0.5、经典 1.0）。它是转售方叠加的折扣计价，官方 API 没有、接口也不给，所以不写死，快照里记 `unit` 与样本数 |
| 峰谷 | 窗口与倍率来自 `billing_expr`（接口没有「当前是峰是谷」字段），时刻判定本地做（复用 `pricing-tiers.ts`）|
| 分组映射 | `gpt-6.1-sol` 的 `enable_groups` 是 `["2","16"]`，映射不到 `group_ratio` 里的组名 → 跳过该模型，不猜 |
| `gpt-6.1-sol` 的 `len` 分档 | 解析器返回 `unsupported`（现有档位只有时间维度），留给后续阶段 |
| 坏数据 | 快照逐字段校验：非法 `HH:MM` / 非法时区 / 负价 / 缺字段 → 丢弃该条（或该模型），不静默按错价算 |
| 缺样本 | 借用同 `billing_mode` 的 `unit` 并标 `derived: true` |

实现：`src/services/api/protocol/pricing-snapshot.ts`（`snapshotAdapterPricing` / `parseSnapshot`，同步读 + memoize）、`src/services/api/protocol/billing-expr.ts`（`parseBillingExpr`：两分支系数 + 窗口 + 倍率）、`scripts/gateway-pricing.ts`（`buildModel` / `learnUnits`）、`modelCost.ts#getModelCosts` 接入顺序、`package.json` 增 `pricing:sync`（保留 `pricing:gateway` 别名）。

实测（2026-11-23 11:34 +08，`bun run pricing:sync`，100 条账单样本）：

```
分组 deepseek / group_ratio 0.25 / unit[tiered_expr] 0.500002
deepseek-v4.1-flash  miss $0.250001  hit $0.005   out $1.000003  （分时 09-12 / 14-18 ×2）
glm-5.3-flash        miss $0.2       hit $0.0575  out $0.7       （经典倍率，unit=1）
→ ~/.claude/pricing-cache/keketoken.json
```

实测中抓到并修掉三个问题（都不是测试能凭空想到的）：

| 问题 | 后果 | 修法 |
|---|---|---|
| `glm` 借用了 `tiered_expr` 的 `unit=0.5` | 价格**差 2 倍**（$0.1/M vs 账单 $0.20/M）| `unit` 按 mode 取实测默认（ratio 1.0），不跨 mode 借 |
| 运行时用 `adapter.providerName` 查快照 | 该值是常量 `'OpenAI Compatible'`，与文件名 `keketoken.json` 永远不匹配 → 快照**静默失效** | 改用 `resolveActiveProviderName()`（session > activeProvider），只在 null 时兜底到 adapter 常量 |
| 快照校验未拒 `from === to` | 空窗口进入档位表，与 `registry#narrowPricing` 口径不一致 | 与 registry 对齐，空窗口丢弃 |

验证：`bun run typecheck` 0 错误；`pricing-snapshot` 12 例 + `billing-expr` 10 例 + `pricing-tiers` 14 例 + `modelCost.pricing` 13 例（新增 2 例：快照优先、回落 settings）+ 文档锚点 2 例，共 51 例通过。

**尚未验证**（下一阶段）：`pricing:verify` 账单回放（把预测 tier / quota 与真实账单逐条对照，`unit` 漂移时要报警）；节假日日历层；快照新鲜度（`fetchedAt` 已写但运行时不判断）；`len` 分档（`gpt-6.1-sol`）。

## 2026-11-23 — 价格表支持分时（峰谷）档位

背景：网关 `GET /api/pricing` 的 `billing_expr` 显示 `deepseek-v4.1-flash` 按北京时间分档：`09:00–12:00` 与 `14:00–18:00` 为 peak（单价 ×2），其余 offpeak。上一轮为了不让成本显示为 0，只能按 offpeak 写一组固定数——结果白天显示值低估一半。

新增（`AdapterPricing` 的可选字段）：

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

| 设计点 | 取舍 |
| --- | --- |
| 基础价语义 | 基础价 = 窗口外（offpeak）；命中窗口再乘 `multiplier`，不写两套价目表 |
| 时区 | 必须用 IANA 名且**是网关的时区**（`Asia/Shanghai`）——本机 `getHours()` 会算错；缺省退本机并允许档位各自覆盖 |
| 窗口 | 半开区间 `[from, to)`；`from > to` 为跨天（22:00–06:00）；`from === to` 视为空窗口并拒绝 |
| 重叠 | 取第一个命中的窗——行为确定，不叠乘 |
| 校验 | 非法 `HH:MM` / 空窗口 / `multiplier <= 0` / 非法时区 → 逐项丢弃并 `console.warn`；`tiers` 非数组 → 整块丢弃但基础价仍生效。绝不静默按错价算 |
| 注入时钟 | `resolvePricingMultiplier(pricing, at)` 可传时间，测试不依赖真实时钟 |

实现：`src/services/api/protocol/pricing-tiers.ts`（纯函数，零依赖）、`modelCost.ts#pricingToModelCosts(pricing, multiplier)`、`registry.ts#narrowPricing` 校验。

验证：`tsc` 0 错误；新增 `tests/services/api/protocol/pricing-tiers.test.ts`（14 例：边界 09:00 含 / 12:00 不含、跨天窗口、时区换算、档位覆盖时区、重叠取值），`registry-pricing.test.ts` 补 3 例校验，`modelCost.pricing.test.ts` 补 2 例倍率生效。

已写入 `~/.claude/settings.json`（备份 `settings.json.bak-20261123-013119`），并用应用链路回放验证：北京 10:30 → 倍率 2、13:00 → 1、15:59 → 2、18:00 → 1。**注意：仓库根目录的 `cli` 是 00:04 构建的旧 bundle，要用新逻辑需重新 `bun run build` 或直接用 `bun run ./src/entrypoints/cli.tsx`。**

## 2026-11-23 — A1 / E3 闭环：网关逐请求账单

背景：计划文档 A1「真实网关 usage 字段及计费口径得到验证」卡了很久，因为它要求在**网关侧**拿到逐请求账单或路由日志。之前只能拿客户端 usage 推算（E2），`credit` 字段单位未知，据此推的「hit/miss ≈ 1:30」与费率表 1:50 矛盾。

实测发现目标网关（one-api/new-api 系）挂了几个只读接口：

| 端点 | 内容 |
| --- | --- |
| `GET /api/log/token?p=0&page_size=N` | **逐请求账单**：`quota`、`raw_cost`、`cache_tokens`、`input_price`/`cache_price`/`completion_price`、`matched_tier` |
| `GET /api/usage/token` | 令牌累计 quota 用量 |
| `GET /v1/dashboard/billing/usage` | 区间金额（分） |

新增 `scripts/gateway-billing.ts` + `bun run billing:gateway`：抓取 → 脱敏（去 username/token_name/ip/user_id/精确时间与首字延迟）→ **用日志自带字段反推公式并逐条复核** → 可选 `--save` 落盘 fixture。

100 条真实记录的结果：

| 项 | 结论 |
| --- | --- |
| `raw_cost = (prompt−cache)×input + cache×cache + completion×completion` | 逐条复算，最大相对误差 **2e-14%**（公式成立） |
| `quota = round(raw_cost × 倍率)` | 倍率中位 **0.125**（offpeak 档 + 渠道分组叠加；文档里没有这层，只能反推），取整偏差 ≤ 1 |
| 换算 | **500000 quota = $1**（与另两个端点互校） |
| 有效单价 | 未命中 **$0.25/M**、命中 **$0.005/M**、输出 **$1/M** → **命中:未命中 = 1:50** |
| 流量结构 | 命中占输入 token 74.7%，但 **miss 仍占总成本 87.6%** |

顺带把 `credit` 钉死：同一条请求双侧对照（客户端 `usage.credit` ↔ 账单 `#3774419`），`credit 0.12` ↔ `raw_cost 3676` ↔ `quota 460` ↔ **$0.00092**，即 `credit ≈ raw_cost/30400 ≈ quota/3800 ≈ $0.0077`。三个独立样本比值一致（±0.5%），说明它线性但**不是货币**（响应里另有 `usage.quota.percent`，疑与订阅额度挂钩）。因此早先由 `credit` 推出的「1:30」作废，真实计费比值以账单为准 = **1:50**。

两个可执行结论：

1. `adapterConfig.pricing` 应按账单填 `inputMissPerMillion: 0.25` / `inputHitPerMillion: 0.005` / `outputPerMillion: 1` / `currency: "USD"`——文档 §7.1 示例里的 `currency: "CNY"` 会让显示金额高估一个汇率倍数（**该 provider 当前没有配 pricing，所以成本显示恒为 0**）。
2. 命中率再高也压不动 miss 那一截（74.7% 命中仍对应 87.6% 成本），这给 P1 前缀优化定了量化目标。

回归：`tests/gateway-billing.test.ts` 直读 fixture，锁住公式零误差、倍率区间、1:50 比值、有效单价、字段不全时返回 `undefined`（不拿估算值冒充账单）、脱敏不残留标识字段。

### 已写入的 pricing 配置（`~/.claude/settings.json`）

该 provider **原先没有配 `adapterConfig.pricing`**，所以成本显示恒为 0。按账单写入：

| 位置 | 值 | 依据 |
| --- | --- | --- |
| `providers.keketoken.adapterConfig.pricing` | USD / miss 0.25 / hit 0.005 / out 1.0 | 495 条真实账单复核（**谷时**）|
| `providers.keketoken.models["glm-5.3-flash"]`（含 `[1m]` 变体）| USD / miss 0.20 / hit 0.0575 / out 0.70 | 实测经典倍率路径（`24×0.4×0.25 + 4×0.4×3.5×0.25 = 3.8 → quota 4`）|

两个附带事实：

1. **深寻模型分峰谷档**：`09:00–12:00` 与 `14:00–18:00`（北京时间）为 peak，价格翻倍（miss $0.50/M、hit $0.01/M、out $2/M）。客户端价格表只能存一组数，所以白天显示的成本是实际的一半。
2. **另两个 provider 故意不配**：`gpt-6.1-sol`、`claude-sonnet-5-5` 当前上游持续 `502/503`，拿不到真实账单记录，分组倍率无法确定（`enable_groups` 与 deepseek 不同）。宁可不配（显示 0），也不写一个可能错 4 倍的推导管数；等它们能调通，一条成功请求即可标定。

验证方式：用应用自己的链路回放（`initAdapters()` → `getCurrentAdapter('keketoken').getPricing(model)` → `calculateUSDCost`），`1M miss` 分别得到 `$0.25`（deepseek，带不带 `[1m]` 都一样）与 `$0.20`（glm），币种符号 `$`。旧设置已备份为 `settings.json.bak-<时间戳>`。

### 对账结果：客户端成本 ≡ 网关账单（E2 ↔ E3）

用 print 模式跑两次同样的短请求（第一次全未命中，第二次前缀命中缓存），拿 `--output-format json` 的 `total_cost_usd` 与同一请求的网关账单行对比：

| 场景 | 应用自报 | 网关账单 | 偏差 |
| --- | --- | --- | --- |
| 全未命中（36,505 miss / out 2）| `$0.00912825` | `quota 4564` = `$0.009128` | 0.003% |
| 高命中（2,969 miss + 33,536 hit / out 46）| `$0.00095593` | `quota 478` = `$0.000956` | 0.007% |

偏差量级就是 `quota` 取整（1 quota = $0.000002），所以：

- **A5 不再是纯估算**，客户端成本表与账单同口径（价目表写得对、usage 映射也对）；
- 命中那一次比全未命中省下 **89.6%**，与账单的 1:50 价格比一致；
- 也解释了为什么之前的 `credit` 不能当钱用：账单里根本没有它。

## 2026-11-23 — provider 错误样本探针

背景：计划文档 §6.2 要写 `error-classify.ts`，但本链路独有的事实——目标网关对「上下文超长 / 媒体超限」的真实措辞——未知。文档约束：不许照抄 Anthropic / OpenAI 措辞去猜。

新增 `scripts/probe-provider-errors.ts` + `bun run probe:provider-errors`：

| 项 | 处理 |
| --- | --- |
| 配置来源 | 直接读 `~/.claude/settings.json` 的 `providers.<name>.env`（`ANTHROPIC_BASE_URL` / `ANTHROPIC_AUTH_TOKEN`），不需要手工粘贴密钥 |
| 默认行为 | **dry-run**，只打印场景规模与最坏成本量级；`--yes` 才发请求 |
| preflight | 先跑 `control_invalid_model`（不耗 token）；遇 401/403 自动停，除非 `--force` |
| 场景 | `context_length`（窗口+8000 的超窗文本）、`many_images`（150 张 1x1 PNG），`--all` 额外带 `oversized_image`（20000×20000 PNG 头） |
| 产物 | `tests/fixtures/provider-errors/<provider>__<scenario>.json`，含 `status` / `outcome` / `parsedError{type,code,message}` / 已脱敏截断的 `rawText` / `requestShape` |
| 不落盘 | 请求正文（只有计数、内容类型、`bodySha256_8`）、API key、`set-cookie` 类响应头 |

两个刻意的副作用：探针全部 `stream: false`，顺带补齐计划文档 §10 A2 缺的非流式真实样本；`outcome=accepted`（200）本身也是结论——说明该网关没有该限制，例如 `context_length` 被接受就说明本地 `adapterConfig.contextWindow` 高估。

验证：`bun run typecheck` 0 错误；`bun run vitest run` 224 文件 / 2147 用例通过（3 skipped）；两条协议路由的 dry-run 均正常（`keketoken` → `/chat/completions`，`keketoken-claude` → `/messages`），**尚未真正发送请求**。

首次采样（2026-11-23，真实运行 `--yes`）暴露了探针自己的 bug：preflight 按状态码判鉴权，而 keketoken 对「不存在的模型」返回 `403 access_denied / model_not_allowed` —— 令牌其实有效，采集却被误停。

已修：`judgePreflight` 改为读 `code`/`type` 与文案判定（401 或 key/token 类 code/中文「令牌无效」→ `auth_failed`；`model_not_allowed` → 通过），控制场景的 fixture 增记 `preflightVerdict`。用例直接拿这条真实样本锁死（`tests/probe-provider-errors.test.ts`）。

这条样本的额外价值：信封是 `{error:{message,type,code,param}}`，且 **message 是中文**。因此分类器既不能按状态码判（403 有两种含义），也不能按英文措辞匹配（`isMediaSizeError` 的英文子串在本链路极可能永不命中）。

第二轮采样（真实运行）：

| 场景 | 结果 | 含义 |
| --- | --- | --- |
| `context_length`（≈1.0M 估算 token）| `200`，`prompt_tokens=896037`、`finish_reason=length`、`credit=29.44` | 896k 输入被**接受**，本网关不在 1M 前拒绝；要抓超长错误得继续往上撞 |
| `many_images`（150 张 1x1 PNG）| `400 server_error` / `code:"400"`，内嵌 upstream「这次对话的内容这个模型不接受…」+ `actions:[SWITCH_MODEL,…]` | **不是**媒体尺寸错误，是通用「内容/模型不接受」包装，无法与内容类拒绝区分 |

因此：**不**把这条文案扩进 `isMediaSizeError`——那会让媒体恢复误删用户图片后重试。

顺带从 `credit` 得到一条 E2 级证据（三样本）：27,599 全 miss → 0.91、896,037 全 miss → 29.44（两次相差 0.35%）、27,392 高 hit → 0.03，即 `credit` 按 token 线性计量，hit/miss ≈ **1:30**；而文档 §4.10 引用的费率表是 1:50，两者不一致，需向网关确认 `credit`↔人民币系数。

新增三个待跑场景：`single_image`（单图基线）、`images_2/10/50`（数量梯度）、`context_length_x2`（两倍窗口逼出超长）；`--scenario` 改为可重复。

第三轮采样（图片数量梯度，真实运行）：

| 图片数 | 结果 |
| --- | --- |
| 1 | `400 server_error` / `code:"400"` |
| 2 / 10 / 50 / 150 | 同上，文案**逐字相同** |

结论：1 张就失败、各档文案不变 ⇒ 这不是「媒体尺寸/数量超限」，而是**模型能力不接受媒体**。所以：

- **不**把这条文案扩进 `isMediaSizeError`（那会让媒体恢复删掉用户图片后重试，比不恢复更糟）；
- 用户侧已有既有兜底：「400 + 会话含图片」 → 提示切换到视觉模型，不动用户图片；

第四轮采样（`context_length_x2`，约 2.0M 估算 token，真的花了 ¥0.5 量级）——**这轮挖出一个真 bug**：

```
400 server_error / code:"400"
exceeds the model limit. Please shorten the content, remove large attachments, or start a new task.
本次输入加上历史对话超过了模型上限。请精简内容、删掉大附件，或新建任务。
```

`normalizeContextLengthMessage` 的匹配表里没有这个句式（原有 OpenAI/DeepSeek/vLLM/Qwen/Moonshot 几类），也就是说：**真实超长时，本网关的报错不会被认成 PTL**——不会触发压缩，用户只看到一条原始 400。已补匹配器（无数字 → 归一化为 `prompt is too long (upstream: …)`，gap 不可解析时降级逐组压缩）。

同时把「不能误伤」写进同一条测试：同网关的媒体能力拒绝（`这个模型不接受`）**不得**被归一化成 PTL（压缩降不下图片能力，会死循环）。

窗口边界收敛：896k 接受、2.0M 拒绝 ⇒ 真实上限在 0.9M–2M 之间，`contextWindow=1000000` 落在区间内。

## 2026-11-23 — provider 错误语义分类器

新增 `src/services/api/protocol/error-classify.ts`（`classifyProviderError`），只做三件事，每条都有 fixture 支撑：

| 规则 | 依据 |
| --- | --- |
| 读机器可读 `code`：`model_not_allowed` / `context_length_exceeded` | 文案会本地化（中文）并被上游截断（`upstream 400: sue. …`），不可匹配 |
| PTL 兜底认 `prompt is too long` | shim 已把各家超长文案归一化成这个带数字的句式 |
| 保留 Anthropic 媒体尺寸措辞表 | 已确认的旧路径不回退；`isMediaSizeError` 改为委托分类器（单一事实源） |

顺带修一个真实错向：上游 `code` 原先在 shim（`openai-fetch-adapter.ts#toAnthropicErrorResponse`）里被丢掉，导致 `403 + model_not_allowed` 落进通用 401/403 分支，提示「Please run /login」——**凭据其实是好的**，白跑一趟。现在 `code` 会写进 Anthropic 错误信封，`getAssistantMessageFromError` 与 `classifyAPIError` 都据此分流（`model_not_allowed` → 引导 `/model`）。

回归：`tests/services/api/provider-error-classify.test.ts` 逐条读 `tests/fixtures/provider-errors/*.json` 断言，包括反向断言「图片梯度场景不得归为 `media_size` / `context_length`」；`tests/services/api/openai-fetch-adapter.test.ts` 断言信封保留 `code`（无 code 时不凭空造）。

## 2026-11-23 — 媒体超限恢复（strip-retry）

背景：计划文档 §6.1 缺口 1/4——图片/PDF/多图被拒时本轮直接终止。扣留判定依赖 `reactiveCompact?.isWithheldMediaSizeError`，而该模块是 ant-only 能力，在外部构建里恒为 `null`，判定恒 `false`。

关键决定：**不复活 `reactiveCompact`**。它的门控是 `feature('REACTIVE_COMPACT')`，打开会连带改变 PTL 扣留与 auto-compact 的预判分支（`query.ts` 里 `!(isReactiveCompactEnabled() && isAutoCompactEnabled())`）。媒体恢复不依赖任何缓存/摘要语义，因此落成独立模块。

| 提交 | 内容 |
| --- | --- |
| 本次 | `src/query/mediaRecovery.ts`：`tryStripMediaForOverflow`（一次 strip-retry，拒绝原因 `already_attempted` / `aborted` / `media_unstrippable`）+ `countMediaBlocks`（与 `stripImagesFromMessages` 同作用域：user 消息 + `tool_result.content` 嵌套） |
| 本次 | `src/query.ts`：扣留判定改用 `isMediaSizeErrorMessage`；门控改为 `countMediaBlocks(messagesForQuery) > 0`（不再读 stub）；剥离成功后 `transition.reason = 'media_strip_retry'` 并提示移除块数；剥离无效则原样浮出错误；媒体重试耗尽后返回 `image_error` 而非 `completed` |
| 本次 | `src/query/transitions.ts`：`Continue` 新增 `media_strip_retry` |
| 本次 | `tests/query/mediaRecovery.test.ts`：剥离成功 / 无媒体 / 剥离无效 / 已尝试 / 已取消 + 计数作用域 + 「剥离后计数归零 ⇒ 不再扣留」防螺旋不变式 |

防螺旋机制：不引入新的 attempt 计数器——「媒体计数在剥离前后是否下降」同时决定扣留与重试；剥离成功后计数归零，重试轮不再扣留，重复拒绝自然浮出。`transition.reason === 'media_strip_retry'` 作为第二道保险。

验证：`bun run typecheck` 0 错误；`bun run vitest run` 223 文件 / 2130 用例通过（3 skipped）；`bun run build` 成功（验证未破坏 `feature()` 宏约束）。

已知限制：

1. 判定复用 Anthropic 措辞（`image exceeds maximum` / `many-image` / `maximum of N PDF pages`），OpenAI 兼容网关措辞未覆盖——需计划文档 §6.2 的真实超限样本扩充词表。
2. 只有单元级验证，没有驱动真实 queryLoop 的 413 mock 端到端用例。
3. 只做媒体剥离，token 层 strip-retry 未做。

## 2026-11-21 — 缓存前缀血缘修复 / trace 写入修复与 E0↔E1 对齐 / provider 价格表

三条独立但共用同一条链路的改动，都先取证再改代码。

### ① 缓存前缀比较：从「降级为恒 unavailable」改为「按会话+agent 血缘隔离」

此前观测器用模块级"上一条请求"状态做前缀比较，并发 subagent / 压缩 fork 交替请求会互相污染基线；随后整套比较被降级为恒 `unavailable`，能力与用例一起丢失。

| 提交 | 内容 |
| --- | --- |
| `2b28c44` | 比较键改为 `getSessionId()` + `getAgentContext()?.agentId`，主线程与每个 subagent 各自一条血缘（基线 LRU 上限 64）；新增 `comparisonStatus`：`unavailable` / `compared` / `rebaselined`（同血缘消息数变少 = 压缩 fork/侧链，只重建基线不断言断裂）；纯追加输出 `messagesAppendOnly=true` + `prefixBrokenAt=null`；摘要新增 `lineage=` 哈希。分析器兼容旧日志（`appendOnly` 旧名 / 更早只有 `prefixBrokenAt` 的构建按 "null=无可比较基线" 读），并对 `prefixTruncated`、`rebaselined`、换血缘分别告警 |
| `5955ee7` | 计划文档纠错：重写 §6.1（413 已有 `tryCompactForOverflow` 兜底，原"任何 413 直接终止"作废）；修正 `tryReactiveCompact` 契约（`Promise<CompactionResult \| undefined>`）；删除过期的 `tsc 1953 错误` 与已修复的 `reasoningEffortMap` 风险；附录 B 行号改为 `路径#符号` 并新增锚点测试 |

旧观测日志回读结论（计划 §4.9.1）：165/166 轮都报"断裂"且断点随消息数单调增长、`appendOnly=true` 为 0 —— 那是修复前构建的假阳性，不能当作"历史消息被改写"的证据。

### ② trace：写入交错根因修复 + `trace repair` + E0↔E1 对齐

2026-11-10 会话 trace 的「turn 38 无 response / turn 39 无 request」不是丢包，而是一条 1.8MB 的 `response` 与下一条 `request` 交错写进同一行（当时 `appendTraceRecord` 还没有 per-file 锁，锁在 `de2bb2f` 才加入）。

| 提交 | 内容 |
| --- | --- |
| `6705e55` | 写入侧：追加前检测文件末尾换行，半条记录时先补 `
`（`needsLeadingNewline`）。修复侧：`repairTraceFile`/`salvageTraceRecords` + `trace repair <sessionId> \| --file <path> \| --all`（按括号配对、字符串/转义感知地从交错行打捞完整记录，原文件备份 `.bak`）。对齐侧：`scripts/align-cache-obs-trace.ts`（`bun run align-cache-obs-trace`）按 `requestHash ↔ sha256(JSON.stringify(body))` 配对 E0/E1，逐字段校验 usage，缺口/损坏行/顺序兜底显式告警 |
| `2cd6dcf` | 计划文档 §4.9.2：实测与边界（E0≡E1 不等于 E3） |

真实文件实测：对齐 164/164 hash 命中、164/164 usage 一致；`trace repair` 结果 `kept=329 dropped=2 salvaged=1`（找回被吞掉的 turn=39 request），修复后损坏行 0，剩余缺口仅 turn=38 response（大记录被截断，无法恢复）。

### ③ provider 价格表：OpenAI 兼容路线的成本估算

`getModelCosts` 对非 Anthropic 路径直接返回 0，`/cost` 与 `statusLine` 成本对 DeepSeek/GLM 恒为 0；而 `adapterConfig` 没有 `pricing` 字段，写进 settings 会被 registry 静默丢弃。

| 提交 | 内容 |
| --- | --- |
| `90da677` | `AdapterPricing`（**每百万 token**，与 `docs/cache/*.json` 同口径）；`ProtocolAdapter.getPricing?(model)`；registry 收窄 provider 级与 `models.<id>` 级 pricing（缺必填/负数/非数字整块丢弃并 warn，未知键/非法 currency 只丢该键）；`pricingToModelCosts` 接入 `getModelCosts`（hit 缺省按 miss 计、write 缺省 0），流式与非流式两条记账路径生效；`cost-tracker` 符号跟随币种 |
| `292010b` | `getCostCurrencyCode()` 导出，`statusLine` 新增 `cost.total_cost_currency`（缺省 `USD`），说明 `total_cost_usd` 的数值口径 |
| `e98cde1` | 计划文档 §7.1 改为实际 schema，新增 A5 验收行 |

成本是客户端按配置费率的**估算（E2 级）**，不是网关账单；Anthropic 协议 provider 不受影响。

### 验证

| 阶段 | 全量测试 | 说明 |
| --- | --- | --- |
| 前缀血缘修复后 | 2094 passed / 3 skipped | +新增血缘隔离、append-only、rebaseline、截断告警、契约测试 |
| E1 对齐 + trace repair 后 | 2106 passed | +残行保护、并发大记录、打捞/修复、对齐器 7 例 |
| pricing 落地后 | 2121 passed | +registry-pricing 6 例、modelCost.pricing 9 例 |

每阶段 `bun run typecheck` 均 0 错误（旧文档记载的"1953 错误"已不成立，已作废），`git diff --check` 干净，历史保持线性。

## 2026-11-11 — 重复工具调用提醒与上下文溢出恢复

- query 轮次中连续相同工具调用达到第 3 次时向模型加入温和提醒；第 5/8 次升级为详细提醒。提醒不阻断工具执行，并在下一次请求消息中追加。
- 自动压缩阈值增加非负保护；上下文窗口预算的 warning 百分比在零阈值时返回有限值。
- 自动压缩启用时，遇到明确的 prompt-too-long 错误会尝试一次压缩；只有估算 token 数下降，或 token 估算持平但模型可见历史内容缩短时才重试。失败、取消或无进展时停止恢复。
- 详见 [`README.md`](README.md#上下文管理与工具调用保护)；OpenAI 兼容 Provider 的详细配置说明见本地 `docs/openai-provider-guide.md`。
- 验证：`bun run test`（2062 passed / 3 skipped）、`bun run typecheck`（通过）。

## 2026-11-10 — P0 wire/cache 观测落地 + trace 取证能力补齐

两条工作线：① 把 P0 缓存观测从 worktree 合并回主仓库，并补齐计划要求的读取出口；② 为 `docs/openai-adapter-review.md` 的「未做事项 / 局限」补齐两处取证缺口（此前拿不到实测证据，必须改代码）。

### ① P0 wire/cache 观测（计划 `docs/2026-11-01-cache-prefix-optimization-plan.md` §4）

| 提交 | 内容 |
| --- | --- |
| `d3b626e` | 新增 `src/services/api/cacheObservation.ts`：有界内存观测最终 wire 请求体与原始 usage 字段；`openai-adapter.ts` 流式与非流式双路径埋点。只存 sha256 哈希与计数，不落原始正文（A3） |
| `dd4bb63` | 补齐计划 §4.5 要求的读取出口：`api: cache-obs request\|usage` 脱敏摘要经 `logForDebugging` 输出；非 debug 会话由 `debug.ts:shouldLogDebugMessage` 拦截，零落盘 |
| `763e35e` | `prefixTruncated` 标记（消息数 > 2048 时不得读作「前缀未变」）+ `scripts/analyze-cache-obs.ts` 日志分析器 |

真实观测代码 → 真实 debug 日志 → 分析器，端到端输出：

```
REQUESTS (3)
turn  requestHash  prefixBrokenAt  prefixTruncated  model  tools    system
1     34bcb008     null            false            -      -        -
3     fc10e510     2               false            -      CHANGED  -

USAGES (3)
turn  source  hit   hitFields                miss  missFields                prompt  completion
1     stream  700   prompt_cache_hit_tokens  100   prompt_cache_miss_tokens  800     20

VERDICT: determinable
```

分析器**刻意不计算命中率**（计划 §4.7）：结论只有 `determinable` / `undeterminable` / `no-data`；缺字段与 `prefixTruncated` 会显式告警。

已知限制（已登记计划文档 §4.9）：内存报告环形 100 条（debug 日志逐条写、不受此限）；前缀比对只覆盖前 2048 条消息；埋点仅 openai-compatible 链路，anthropic 路径只能作对照；**A1 真实网关实测尚未执行**，不得声称已验证缓存语义。

### ② trace 取证能力补齐（`23b5d79`）

| 缺口 | 原实现问题 | 修复 |
| --- | --- | --- |
| 逐条 SSE 事件不可得 | `storeStreamEvents` 恒为 `false`（`query.ts` 传 `{}`），非标准 `finish_reason`、缺 `id`/`model` 的 chunk、未知 chunk 形态**无法取证**；未知类型还只打一条 `console.warn` | 新增 `--trace-stream-events`（隐含 `--trace`，不启 viewer）→ `TRACE_STORE_STREAM_EVENTS=true` → 响应记录新增 `data.stream_events` |
| 非 JSON 错误体被丢弃 | 非流式路径用 `responseClone.json()`，解析失败时 body 已被消耗、异常被 catch 吞掉 → text/html 的 400/404/413 原文**零留存** | 改为先 `text()` 再自行 `JSON.parse`；失败时记 `{ rawText, truncated }`，上限 `RAW_BODY_MAX_CHARS = 8192` |

默认行为不变：不开开关不写 `stream_events`；JSON 响应解析结果与之前一致（回归用例锁定）。

### 验证

| 阶段 | 全量测试 | 说明 |
| --- | --- | --- |
| 合并 P0 观测后 | 2029 passed / 3 skipped | 与合并前逐字节同一树 |
| debug 摘要出口后 | 2031 passed | +2 用例（摘要内容、A3 不含原文） |
| prefixTruncated + 分析器后 | 2042 passed | +11 用例（含 9 例解析/判定/渲染） |
| trace 取证补齐后 | 2046 passed | +4 用例（rawText 兜底、超限截断、事件默认不存、opt-in 留存） |

每阶段均 `bun run typecheck` 通过、`git diff --check` 干净；分支历史保持线性（无 merge 提交）。

### 遗留

- **A1 真实网关实测**：同一次会话开启 `--trace-stream-events --debug-file obs.log` 可同时喂缓存实验与 adapter 复审，对照表见 `docs/openai-adapter-review.md` §取证通道。
- `--trace` 会把完整请求正文（含 prompt）落盘到 `~/.claude/traces/`，属既有 opt-in 行为；与观测器 A3 不冲突，但需确认留存策略。
- 计划 §4.2 声明的 `estimatedUncachedInputTokens` / `ratio` 未实现（前者会被误当服务端 miss，后者按要求需验证后才计算），偏差已登记 §4.9。

## 2026-09-16 — 对照会话日志修复 P0 级缺陷（execa 选项名 / 明文密钥落盘 / max_tokens 上限）

本轮以一份会话日志分析（`C:\Users\Dell\Downloads\debug\debug\`：2 份启动日志 + 1 份 6954 行主会话日志 09:37:55→12:33:05 + 1 份 API 400 样本）为输入，**逐条复核报告断言后**修复其中经证实成立的项。报告本身有 2 处实质性错误，复核结论记录在末节。

### 🔒 修复 #1 — `execa` 选项改名导致 git 索引从未生效（提交 `9ecefe7`）

**证据**（主会话日志，同一组 4 行重复 **121 次**）：

```
[FileIndex] getFilesUsingGit called
[FileIndex] git ls-files error: The "signal" option has been renamed to "cancelSignal" instead.
[FileIndex] git ls-files returned null, falling back to ripgrep
[FileIndex] ripgrep: 3787 files in 87ms
```

**根因**：`src/utils/execFileNoThrow.ts:112` 传 `signal: abortSignal`。execa 9.x（`package.json` 锁定 `^9.6.1`）已改名为 `cancelSignal`，且是**同步抛出**而非 rejected promise。

**影响面审计**（避免只修表象）：全仓 `grep` 确认只有该一处把 `signal` **选项**交给 execa；`utils/ripgrep.ts:139/226/257/307`、`utils/shell/prefix.ts:233`、`utils/hooks.ts:2159` 等处的 `signal` 是 node 原生 `execFile`/`spawn` 的合法选项，不受影响；`components/agents/generateAgent.ts:154`、`components/Feedback.tsx:453` 的 `signal` 是应用层字段名，非 execa 选项。

**为何长期隐藏**：异常在 `src/hooks/fileSuggestions.ts` 的 `catch` 中被 `logForDebugging` 降级为 DEBUG 一行（文件名 `-NoThrow` 即"永不抛"语义），看起来像"仅警告"。

| 指标 | 修复前 | 修复后 |
| --- | --- | --- |
| git 索引路径 | 永远失败 → ripgrep 兜底 | 正常 |
| 单次索引刷新 | 平均 **206.2ms**（峰值 542ms），其中 ripgrep 平均 97.7ms（峰值 219ms） | 省去 ripgrep 段 |
| 日志级别 | DEBUG（静默） | DEBUG + **ERROR**（显式） |

**改动**：`signal` → `cancelSignal`（含原因注释）；`fileSuggestions.ts` 的 catch 补 `logError`（保留原 DEBUG 行便于对照）。

**回归测试**：新增 `tests/utils/execFileNoThrow.test.ts`（4 用例）——锁定 execa 9.x 对旧选项名确实报错（防上游行为漂移）、`abortSignal` 正常传递、中止时确实失败、始终 resolve 不抛异常。

### 🔒 修复 #2 — 明文 API 密钥写入日志（提交 `ac021ed`）

**证据**：主会话日志第 5451、5609、5677、5744、5793、6014、6166、6409、6457 行（共 **9 处**）含 `"ruleContent": "KEY=\"sk-weaviate-…\""`。权限规则 + 文件快照被原样写进 debug 日志，等于凭证直接落盘。

**修复**：新增 `src/utils/logRedaction.ts`，在 `logForDebugging` **出口单点接入**（覆盖所有日志调用方，含 multiline JSON 化之前），三类规则：

| 规则 | 覆盖形态 |
| --- | --- |
| `Bearer <token>` | `Authorization: Bearer xxx`、`"authorization": "Bearer xxx"` |
| 具名密钥 | `api_key`/`apikey`/`access_token`/`auth_token`/`token`/`secret`/`password`/`key`（**带词边界**，避免 `monkey`/`hockey` 误伤），兼容 JSON `"k": "v"`、env `K=v`、shell `K="v"`、日志内转义 `K=\"v\"` |
| 已知前缀 | 无具名时的 `sk-*` |

**设计取舍**：保留前后缀（`sk-wea…b3ad`）便于事后定位是哪把 key；长度 ≤12 一律整体替换，避免前后缀拼出原值；脱敏**幂等**（掩码含 `…`，切断 token 连续段）；可用 `CLAUDE_CODE_DISABLE_LOG_REDACTION` 临时关闭。

**回归测试**：`tests/utils/logRedaction.test.ts`（10 用例），含对**真实泄露原文**的回归与"不误伤普通文本/布尔值/短值"的反向断言。

> ⚠️ **代码脱敏只防未来泄露**。已落盘的 key 仍需立即轮换；原日志文件本身即凭证载体，不应外发。

### 🔒 修复 #3 — 输出上限未按供应商建模（提交 `7686d6d`）

**证据**：`zai` 网关返回

```
The max_tokens parameter is illegal.：限制数值范围[1,131072]
originalModelId: "zai/glm-5.3-flash"   resolvedProvider: "zai"   isRetryable: false
```

**回证**：该报错与主会话日志第 **1620-1621** 行（09:48:59，`zai/glm-5.3-flash`，`attempt 1/11`）逐字同源——即真实发生且被重试协议接管的失败，非孤立样本。

**根因**：全仓 `grep -rn '131072'` **零命中**，供应商上限从未建模，且三处入口无校验：

1. `context.ts` 的 adapter 显式配置分支 `upperLimit = explicit` 直接信任用户值；
2. `openai-adapter.ts` 的 `body.max_tokens = request.maxTokens` 无 wire 侧兜底；
3. `registry.ts` 的配置收窄只做 `Number.isFinite`。

> **否定性结论（避免重复踩坑）**：原报告指出的 `getModelCapability` 抬升 `upperLimit` 路径**不成立**——`case 'glm'` 在该段之前已 `return`，且 `getModelCapability` 受 `modelCapabilities.ts:48` 的 `USER_TYPE !== 'ant'` 硬门控，对普通用户是**死代码**。

**修复**：新增 `src/utils/model/modelOutputLimits.ts`（零依赖，供 `context.ts` 与 `openai-adapter.ts` 共用，避免互相 import 成环），按模型识别上限：GLM 131072 / deepseek 384000 / mimo 128000，未知供应商不夹取。同步在 `registry.ts` 补配置入口健全性校验（非有限数忽略、越界告警并夹取，含 per-model 的 `models.<id>.*`）。

**🩹 过程中的自我纠错（值得记录）**：初始实现把 `131072` 当成全局常量，**被既有契约测试 `tests/utils/context.test.ts:311` 抓住**——deepseek 的合法 384000 被误夹到 131072。遂改为按 provider 识别，并新增测试显式锁定"deepseek 的 384000 不得被 GLM 的值收窄"。**上限是 per-provider 的，不存在全局值。**

**回归测试**：`tests/utils/modelOutputLimits.test.ts`（10 用例）。

### ✅ 附带结论 — `bashParser` 注入型输入健壮性（提交 `0784291`）

排查 425 次 `tree-sitter unavailable, using legacy shell-quote path` 时发现**原报告前提已变化**：`src/utils/bash/bashParser.ts` 已是 **4305 行（非空行；含空行共 4436 行）纯 TS** 解析器（`getParserModule()` 恒返回模块，无 WASM、无异步 init），`TREE_SITTER_BASH` 开关的作用是启用该解析器而非加载 WASM。

> 行数口径说明：`wc -l` = 4436（LF 数）、`(Get-Content).Count` = 4436，但 `Get-Content | Measure-Object -Line` = **4305**（该 cmdlet 统计的是**非空白行**，即 4436 − 131 个空行）。两种口径均正确，此处同时列出以免后续复核再次误判为偏差。

启用该路径的主要顾虑是解析器在攻击性输入上抛错或返回 null（会迫使调用方回退 legacy）。实测 20 个形态（分号 / `&&` / `||` / 管道 / 重定向 / `$()` / 反引号 / 注释吞掉注入 / 换行 / `&` / IFS / ANSI-C 引用等）**零抛错、零 null**，已固化为 `tests/utils/bashParserAdversarial.test.ts`（43 用例：不抛异常 + 返回 AST 或显式 null + 超长输入 + 深层嵌套 + 空串）。

> **本次不改 `build.ts` 特性开关**：是否启用 `TREE_SITTER_BASH` 属安全判定路径切换，且仓库已有 `TREE_SITTER_BASH_SHADOW` 灰度机制（跑 AST、记录分歧、保持 legacy 权威），应由维护者决策走"直接开"还是"先开 SHADOW 观察"。

### ⏸️ 复核后未修复的项

| 原报告项 | 未修原因 |
| --- | --- |
| **P1-2** `ExitPlanMode` 在非 plan mode 被调用（2 次） | 报告建议"按 plan mode 状态门控工具可见性"与既有设计冲突：该工具 `shouldDefer: true`，被**刻意设计为可延迟调用**（注释：deferred-tool list announces this tool regardless of mode，供 compact/clear 后的 fresh delta 使用），而 `isEnabled()` **无参数**无法读 AppState。改为读全局模式属设计变更而非 bug 修复，留待维护者决策。 |
| **P1-3** `/plugin` 弹窗不推进（2 份启动日志） | `failReason = 'unknown'` 落入失败分支的链路已确证，但修复涉及 reason 语义定义（`unknown` 应视为"已尝试"还是"未知错误"），需产品判断。 |
| **P2-1** Ink blit 失效（390 次） | 仅确证现象（screen 峰值 5069 行、Slow render 212.3ms），**未定位根因**，不属本轮范围。 |
| **P2-4** Windows 功能缺失提示（131 次） | 属平台能力缺失，非缺陷。 |

### 📊 验证结果

| 检查 | 结果 |
| --- | --- |
| `tsc --noEmit` | **exit 0**（输出 0 字节） |
| 全量测试 | **1891 passed / 2 skipped / 0 failed**（+67 为本次新增用例，基线 1824） |
| `bun run build` | exit 0，`cli` 10.0 MB |
| `bun run build:node` | exit 0，`dist/miniclaude-node.js` 10.7 MB |
| 新增测试抗负载 | 4 文件 **67/67 通过**（20 路 CPU 争抢下） |

> ⚠️ 全量测试的口径说明：本轮提交后首次运行曾报 `1 failed`，归因见下节——**预存 flaky，非本轮引入**（基线在同等负载下同样失败 6 项）。上表为干净运行（无人工负载）的口径。

**改动范围**：6 个源文件修改（+139/-10）、4 个文件新增、4 个测试文件新增（+254 行）。提交按作用拆分为 4 个：`9ecefe7`、`ac021ed`、`7686d6d`、`0784291`。

### 🧭 报告复核结论（供后续参考）

除上述已修项外，复核发现原报告有 2 处实质性错误，均已在本轮更正：

1. **P0-2 的"`getModelCapability` 路径"是死代码**（见修复 #3 的否定性结论），且报告"待确认用户是否设置过 `CLAUDE_CODE_MAX_OUTPUT_TOKENS`"的方向对 GLM 无效——该分支已用 `Math.min(envOverride, 128_000)` 正确夹取；
2. **P1-1 的 example 数据表述错误**：报告称"全部 207 条 `tokens=238756`"，实际 `threshold=967000`/`effectiveWindow=980000` 才恒定，`tokens` 是变量（区间 **73913 → 238756**，非单调，13 处回落）。

另有 2 处报告断言经实验**判定为误**（其修订建议已被否决）：

- 附录 `awk ... $5` **原样正确**（`grep -o` 每条匹配是独立记录，耗时即 `$5`；实测 `avg=206.248ms n=121`），改成 `$6` 反而恒得 0；
- 附录 `node -e`（顶层 await）**无需** `--input-type=module`——Node ≥ 22 已支持（本机 v24.18.1 实测原命令直接跑通）。

> **P1-1 的 1M 上下文**（`effectiveWindow = contextWindow − min(maxOut, 20000)` 反推 `contextWindow = 1,000,000`）本轮**未修**：代码内无任何 1M 默认（适配器 128000 / `MODEL_CONTEXT_WINDOW_DEFAULT` 200000），故为配置注入，但这属用户配置问题而非代码缺陷。本轮补充的 `registry.ts` 健全性校验（夹取至 10,000,000 上限）可拦截明显荒谬值，但不改变 1M 本身——是否需要按供应商校验 `contextWindow` 由维护者决策。

### 🔬 追查：全量测试偶发失败（结论：预存 flaky，非本轮引入）

提交后首次全量运行报 `1 failed | 1890 passed`，后续连续多次均 1891 全绿。为排除"本轮改动引入"，做了一轮完整归因。

**判定依据（基线对照）**

| 实验 | 结果 |
| --- | --- |
| 基线 `d457673`（本轮改动前）**空载** | 1813 passed / 13 skipped / **0 failed** |
| 基线 `d457673` **+ 20 路 CPU 负载** | **6 failed** / 1818 passed，失败类别完全相同 |
| 本轮新增的 4 个测试文件 **+ 满负载** | **67/67 通过** |
| 本轮改动后干净全量 | **1891 passed / 0 failed** |

基线在负载下同样失败 → **排除本轮改动引入**。

**三类机制**

**① 真实构建 × 4 文件 × 同一输出路径 × 默认 30s 超时**

| 文件 | 命令 |
| --- | --- |
| `tests/build-node.test.ts:22` | `execSync('bun run build:node --metafile')` |
| `tests/build/node-build.test.ts:16` | `execSync('bun run build:node')` |
| `tests/build/offline-pack.test.ts:16,30` | `build:node` + `pack:offline` |
| `tests/compat/deps-integration.test.ts:15` | `execSync('bun run build:node')` |

四者均写 `dist/miniclaude-node.js`，其中两个还争 `dist/metafile.json`（`scripts/build-node.ts:114,215`）。实测构建耗时：

| 环境 | 耗时 |
| --- | --- |
| 空载 | **229 / 237 / 243 ms** |
| 满负载 | **2089 / 2399 / 2801 ms** |
| vitest 内四路并行 + 负载 | 日志中达 **17.0s / 34.1s / 112.7s** → 撞 30s 默认超时 |

仅 `offline-pack.test.ts:29` 一处显式写了 `timeout: 600000`，其余靠默认 30s。

**② wall-clock 断言在 CPU 争抢下越界（共 12 处）**

最典型 `tests/response-speed.test.ts:10` 的 `expect(elapsed).toBeLessThan(100)`。单独加载 20 个 CPU 占用进程后**确定性复现**：

```
Prompt 加载耗时: 100ms
× Prompt 加载应快速完成 106ms   ← AssertionError: expected 100 to be less than 100
```

同类：`diff-performance.test.ts:21,32,42`、`diff.test.ts:41`、`runtime-benchmark.test.ts:69`、`traceRecorder.test.ts:269`。仓库已有同现象记录：`docs/2026-08-07-conversation-export.md:1293`（"runtime-benchmark 负载波动 flaky，单独复跑通过"）。

**③ 不等待在途写盘就 `rmSync`（首次那次 13ms 失败的元凶）**

`tests/services/trace/traceRecorder.test.ts:15`：

```ts
 afterEach(() => { if (existsSync(testDir)) rmSync(testDir, { recursive: true, force: true }) })
```

但 `src/services/trace/traceRecorder.ts:200/241/302` 的写入是 **fire-and-forget**（`trackTraceWrite`），仅在进程优雅退出时 flush（`ensureTraceCleanupRegistered`）；测试末尾也没调 `flushPendingTraceWrites()`，个别用例仅靠 `await new Promise(r => setTimeout(r, 200))` 硬等。于是 afterEach 可能在写入进行中删目录，复现到的正是：

```
Error: EPERM, Permission denied: \\?\C:\...\Temp\trace-recorder-test-1789591533484
❯ tests/services/trace/traceRecorder.test.ts:15:5
```

首次报的 `1 failed | 1890 passed` 是 **13ms 失败（非超时）**，与该类吻合。该文件与 `rmSync` 一行在基线中已存在（`git log` → `8669468`）。

**为何先前 7 次全量全绿**：该 flaky 是概率性的，依赖 CPU 争抢与 IO 时序，那 7 次恰好均未触发。

**未修（限于测试基建改造，部分已处理见下）**：① 构建类测试移出单元测试、② `dist/` 互斥与唯一输出路径、③ wall-clock 断言改相对基线或加 `retry`、④ `traceRecorder.test.ts` 的 afterEach 先 flush 再删目录。

#### 后续处理（同日）：④ 已修，③ 定位为单例缺陷

**④ 已修复**——`traceRecorder.ts` 的 `flushPendingTraceWrites()` 改为 `export`，测试在 `afterEach` 与读取断言前显式 await（原先靠 `setTimeout(200/300/400/500)` 硬等，负载下写盘未完成即断言）。这是本轮**唯一有直接复现证据**的修复（EPERM 已在全量日志中实际出现）。

**③ 定位：只有一个测试真正坏，其余 4 个稳定**。用“同一文件独立跑 5 次”测各 wall-clock 测试的稳定性：

| 测试文件 | 通过 |
| --- | --- |
| `response-speed.test.ts` | 5/5 |
| `diff-performance.test.ts` | 5/5 |
| `diff.test.ts` | 5/5 |
| `token-usage.test.ts` | 5/5 |
| **`runtime-benchmark.test.ts`** | **0/5** |

`runtime-benchmark` 的断言 `expect(overhead).toBeLessThan(50)` 与真实分布不符：12 次单跑实测为 52.96 / 54.25 / 58.96 / 59.43 / 63.27 / 64.52 / 68.44 / 213.73 / 226.21 / 227.85 / 232.35 %（多数 > 50）；**在未含任何本地改动的原始 HEAD 上同样失败**（163 / 180 / 194 / 214 %）。根因是比值本身不可靠：原生基线波动达 2 倍（实测 3518→6964 req/s），分子分母各自抖动。原注释自称“实测 30%–44%”与事实不符。该用例由 `8669468` 引入后一直处于概率性通过状态（5 次全量仅 1 次通过），属**测试设计缺陷而非代码回归**。

处理（方案 A：改为观测）：移除该断言，保留三行 `console.log` 指标输出，仅校验 `Number.isFinite(overhead)`。性能劣化仍在 CI 日志中可见，但不再以随机变红的断言阻断构建；注释中记录了完整实测分布与后续若要真做守卫应采用的写法（相对基线或 bench 快照）。

**放弃的改动（错误归因）**：定位过程中曾把失败归因为“build project 与 unit 并发跑 esbuild”，并据此改了 `--outdir` 隔离、`deps-integration` 条件 skip、`beforeAll` 单次导入、以及把 projects 串行化（`fileParallelism: false`，实测把全量从 ~20s 拖到 73–93s）。复核后确认：**这些失败峰与人为构造的 CPU 超售负载相关，而非真实回归**；全量在机器空闲时稳定 1891 全绿。相关改动已全部回退，仅保留上述 ④ 与 ③ 两项有证据的修复。

### ⚠️ 本轮操作失误记录（供后人避坑）

定位 flaky 时用 `git worktree add /tmp/baseline` 建基线，为省事把 worktree 的 `node_modules` 做成 **junction（mklink /J）**指向主仓库；随后 `git worktree remove --force` **顺着 junction 删除了主仓库的 `node_modules`**（变空目录），后续命令报 `Cannot find package 'vitest'`。

- **恢复**：`bun install` 重装 406 个包；已验证 `npx tsc --noEmit` exit 0、全量测试回到 1891 passed。
- **教训**：worktree 内不得使用指向主仓库的 `node_modules` junction；基线对照应改用 `git stash`，或在 worktree 内独立 install。

## 2026-09-12 — 第七轮：内联 sourcemap 全量清理（推翻第五轮"维持现状"结论）

针对长期悬置的 `.tsx` 末行内联 base64 `//# sourceMappingURL` 问题做一次性根治。**第五轮"维持现状"结论本轮被推翻**，依据是上游对照链路已失效（见下）。

### 🔍 前置事实核实

- **术语"上游"的确切所指**：同级目录 `D:\Code\AI\ClaudeCode\Claude-Code`，其 `package.json` 为 `"name": "@anthropic-ai/claude-code"` / `"version": "999.0.0-restored"` / `"description": "Restored Claude Code source tree reconstructed from source maps."` —— 即**由 source map 反向还原重建的官方源码树**；早期载体路径为 `D:\Code\AI\ClaudeCode\claude_code_src`（`scripts/tools/diff-upstream-tree.py` L3 硬编码）。
- **上游泄漏与还原流水线的因果关系**：`scripts/tools/extract-from-sourcemap.mjs` L24 存在 `.replace(/^.*?claude_code_src\//, '')`，即该脚本正是用于解析那份还原树；`.tsx` 末行的内联 base64 是**还原流水线留下的产物指纹**，非人工误写。
- 🔴 **关键变化**：实测 `D:\Code\AI\ClaudeCode\claude_code_src` **已不存在**（同级仅剩 `Claude-Code`/`MiniClaude`/`deepseek-harness` 等）。`diff-upstream-tree.py` 与 `compare-with-upstream.py` 的对照链路已断 → 第五轮"删除会破坏上游一致性"的论据**由实际风险降级为原则性风险**。

### ✅ 实际清理

新增工具 `scripts/tools/strip-inline-sourcemaps.ps1`（默认 dry-run，需 `-Apply` 落盘）：

- **匹配条件**：`src` 下 `*.tsx`，且内联 `//# sourceMappingURL=data:application/json` 注释位于**文件最后一个非空行**；
- **硬编码排除**：`node_modules` / `dist` / `coverage` / `.extracted`；
- **格式保持**：按文件实际换行符写回（CRLF/LF 不混用）、保留 UTF-8 BOM 状态、不重排全文件。

| 指标                | 数值                                        |
| ------------------- | ------------------------------------------- |
| 扫描 .tsx           | 521                                         |
| 命中文件 / 行       | **502 / 502**（1 文件 1 行）                |
| 非末行异常（跳过）  | 0                                           |
| 换行符分布          | LF=494、CRLF=8                              |
| 回收体积            | **11,627,176 字节 ≈ 11.09 MB**              |

### 🧪 回归验证（全部通过）

| 项目          | 修复前 | 修复后                              |
| ------------- | ------ | ----------------------------------- |
| `git diff`    | —      | `502 files changed, 502 deletions(-)`（纯删除、零插入） |
| tsc 错误数    | 0      | **0**（`tsc --noEmit` 输出 0 字节，exit 0） |
| `bun run build:node` | — | ✅ exit 0，`dist/miniclaude-node.js` 10.7 MB |
| CLI 冒烟      | —      | ✅ `node dist\miniclaude-node.js --version` → `1.0.0 (Claude Code)`，exit 0 |
| 复扫命中      | 502    | **0**                               |

- 抽样 5 文件（含 CRLF 的 `Stats.tsx`/`AgentTool/UI.tsx`/`DiscoverPlugins.tsx`）末行均为合法 `}`，换行符与 BOM 原样保留，无内容损坏。
- 改动范围：`git status` 503 项 = 502 个 `src/**/*.tsx` + 1 个新增脚本，**无越界改动**。

### 📌 边界与风险

- **未触碰**：`node_modules/**` 的 `//# sourceMappingURL=xxx.js.map`（外部引用，堆栈还原依赖，保留）、`src/services/mcp/config.ts` 的 `sourceMap` 变量（同名但语义无关，误报）。
- **未处理**：`coverage/**/*.html`（生成物且已被 `.gitignore` 忽略）。
- **提交记录**：`e21b7b8`（503 files changed, 172 insertions, 502 deletions）；基线 `940fa866`，如需回退执行 `git reset --hard 940fa866`。
- ⚠️ 另注：第五轮记录的"全库 tsc 1984 错误"在当前版本已不复现（实测 0 错误），相关记录仅作历史参考。

## 2026-09-11 — 第三方端点 host 门控（attribution/cch + metadata）+ 字面量恢复（tsc 91 → 0）

本轮处理 3 项：2 项 API 层 host 判定缺陷（含 1 项元数据泄露）+ 1 项全库类型清理。

### 🔒 修复 #1 — 第三方 Anthropic 兼容端点不再发送 attribution/cch

**现象**：使用 Anthropic 协议的第三方端点（DeepSeek `/anthropic`、自定义中转等）时模型缓存命中率下降。

**根因**：`cch` 是**整请求体的 xxHash64**（`src/utils/cch.ts`：`h64Raw(body, CCH_SEED) & 0xFFFFF`），随 messages 历史每轮必变；该 header 由 `claude.ts:1184` → `buildSystemPromptBlocks` 作为**独立 system 首块**（`cacheScope: null`，不带 `cache_control`）下发。

| 路径 | attribution 块去向 | 是否影响缓存 |
| --- | --- | --- |
| 官方 api.anthropic.com（1P） | 服务端识别剥离/不参与 KV | 否 |
| OpenAI 协议 | `openai-fetch-adapter.ts` `extractSystem` 显式 skip | 否 |
| **Anthropic 协议 + 第三方端点** | **原样进 system 第 0 块** | **是** |

服务端若不剥离，整段 system 均按模型内容参与前缀比对：断点前的**首块每轮变 → 缓存前缀起点失配**，非尾部 churn，而是 org/global 缓存与整段历史缓存全部 miss。

**修复**：`src/constants/system.ts` 的 `isAttributionHeaderEnabled()` 增加 host 门控，复用 `commands/provider/resolve.ts:isAllowedAnthropicHost`（**0 import 纯函数模块**，避免官方 host 白名单多份拷贝；该白名单为安全敏感，恶意域名如 `anthropic-mirror.example.com` 不得误判为官方）。

**行为变更**：

| 场景 | 改动前 | 改动后 |
| --- | --- | --- |
| 官方 api.anthropic.com | 发 attribution/cch | **发（不变）** |
| 第三方 Anthropic 端点 | 发（cch 每轮漂移拖累缓存） | **不发** → system 前缀稳定 |
| env `CLAUDE_CODE_ATTRIBUTION_HEADER=0` | 关闭 | 关闭（官方仍可手动关） |
| env `CLAUDE_CODE_ATTRIBUTION_HEADER=1` | 强制开 | 官方 host 仍开；第三方 host **不能强制**（host 判定优先） |

注：`=0` 的语义是**整块从 system 数组消失**（`filter(Boolean)` 剔除），不是"固定 cch"；代价是 `cc_version` 归因、`cc_entrypoint`、`cc_workload`（cron→低 QoS）与 fast mode 门控一并关闭，故未采用"全局默认 =0"。

新增 `tests/constants/system.test.ts`（8 用例）：未设 baseUrl（默认官方）发送 / 官方 host 发送（含 `cch=00000` 占位符）/ DeepSeek 端点不发 / 自定义代理不发 / `anthropic-mirror.example.com` 恶意域名不发 / 无效 URL 不发 / 官方 host 可被 `=0` 关闭 / 第三方 host 即使 `=1` 也不能强制。

> 详细机制分析与否决方案记录见 `docs/2026-09-09-cch-cache-miss-analysis.md`（本地文档，`docs/` 未纳入版本控制）。

### 🔒 修复 #2 — `getAPIMetadata()` 第三方判定改用单一事实源（防元数据泄露）

`src/services/api/claude.ts` 原为**子串匹配**：

```ts
const isThirdPartyApi = baseUrl && !baseUrl.includes('anthropic.com')
```

与 `resolve.ts` 决策 3（禁止子串匹配）口径冲突，危害不止"多发字段"：

- `https://foo.anthropic.com.evil.io` → `includes` 为真 → 判为**官方** → 向非官方 host 发送含 `account_uuid` + `session_id` 的完整 `metadata.user_id`；
- 反向：含该子串的合法中转同样被误判。

**修复**：改为 `isFirstPartyAnthropicBaseUrl()`（`claude.ts` 既有 import，即 `isAllowedAnthropicHost` 的薄封装），零新增依赖、无循环依赖风险；未设置 baseUrl = 官方默认，与 `isAllowedAnthropicHost(undefined) === true` 语义一致。受益调用点 **4 处**：`claude.ts:473`（`verifyApiKey`）、`claude.ts:1492`（主请求）、`utils/sideQuery.ts:195`、`services/tokenEstimation.ts:257`。

新增 `tests/services/api/metadata.test.ts`（6 用例）。**有效性反证**：临时回退为旧 `includes` 实现 → 2 用例失败，失败输出直接打印出泄漏的 `session_id`；恢复修复版 → 6/6 通过。测试以 `importOriginal` 部分 mock `config.js` / `auth.js`，不读真实 `~/.claude` 配置。

### 🛠 修复 #3 — 恢复被写死为字面量的 `USER_TYPE` / `NODE_ENV`（tsc 91 → 0）

**根因**：源码中 **88 处** `"external" === 'ant'` 与 **5 处** `"production" === ...` 是**字面量替换残留**（`git blame` 于**改动前**指向建仓初始提交 `^561531e`；改动后这些行的 blame 归属本轮提交，非 `scripts/build.ts` 的 `--define` 所致）。二者共同架空 `--define` 并让 `tsc --noEmit` 报 91 个 TS2367、非零退出。

**修复**：改回 `process.env.USER_TYPE` / `process.env.NODE_ENV` —— 与 define 设计对齐（define 正是针对该形态，构建期整体折叠，**Ant 分支照旧保留**，便于上游代码同步）。

> **否定性结论（避免重复踩坑）**：代码审查报告 P1 建议的 `const IS_ANT = "external" === 'ant'` **经实测仍报 TS2367**，三元形式与显式 `boolean` 标注同样不可行；仅 `process.env.USER_TYPE` 读取或 `("external" as string)` 可消除。

**顺带修复被字面量掩盖的 2 处行为**：

| 文件 | 注释所述原意 | 字面量造成的后果 |
| --- | --- | --- |
| `src/hooks/useTypeahead.tsx` | `// Skipped under NODE_ENV=test` | `"production" !== 'test'` 恒 true → 测试中仍启动后台文件索引构建（正是注释警告的 `git ls-files` 扫描与 setImmediate 泄漏） |
| `src/tools/testing/TestingPermissionTool.tsx` | 测试环境应启用 | `"production" === 'test'` 恒 false → 始终禁用；原测试用例名与断言本自相矛盾（名为"应该在测试环境启用"，断 `false`），已一并对齐为 `true` |

涉及 30 个源文件 + 1 个测试文件（`tests/tools/testing/TestingPermissionTool.test.ts`），88 + 5 处替换为纯机械替换（审计确认：0 处非比较用途、0 处反向操作数、无跨行）。

### 📊 验证结果

| 检查 | 结果 |
| --- | --- |
| `tsc --noEmit` | 91 → **0**（exit 2 → exit 0） |
| 全量测试 | **1824 passed / 2 skipped / 0 failed**（+6 为本次新增用例） |
| `bun run build` | exit 0；生产产物语义不变（`process.env.USER_TYPE` / `NODE_ENV` 运行时读取均 **0** 处，define 完全折叠） |
| `bun run build:dev` | exit 0；`injectIntoDevTools` 已可达（dev 分支恢复正确行为） |
| `./cli --version` 冒烟 | exit 0（生产 `1.0.0` / dev `1.0.0-dev.<stamp>`） |
| 全局审计 | 全仓"是否官方 host"判定已收敛至 `resolve.ts` 单一事实源（9 处调用点全部经 helper：`commands.ts:230`、`system.ts:48/65`、`claude.ts:424/1591`、`client.ts:210`、`api.ts:202`、`modelCapabilities.ts:50`、`toolSearch.ts:303`）；无残留子串匹配 |

**提交**：`f1a27eb`（cch host 门控）、`f51ec05`（metadata 判定统一）、`804a922`（字面量恢复），按作用拆分。

## 2026-08-06 — 第六轮修复（第五轮新增问题 #1 修复落地 + 问题 #2 复核）

针对第五轮新增的 2 个重大问题进行逐项处理：

### ✅ 修复 #1 — `src/utils/hooks.ts` 缺失的 23 个 `Hook*Input` 类型

第五轮记录"hooks.ts 仅映射 5 个 Hook\*Input 类型，其余 23 个类型缺失"。本轮实测并修复：

- **根因核实**：本地 `hooks.ts` 实际从 `agentSdkTypes.js` 导入了 **27 个 Hook\*Input 类型**（L82-108），但 `src/entrypoints/sdk/coreTypes.generated.ts`（被 `coreTypes.ts` + `agentSdkTypes.ts` 重导出）仅声明了 `HookInput` 基础类型与 `PermissionMode`/`HookEvent`，未声明任何具体 `Hook*Input` 子类型 → 产生 **25 个 TS2305（模块无导出成员）**；
- **修复方式**：在 `src/entrypoints/sdk/coreTypes.generated.ts` 内按上游 `entrypoints/sdk/coreSchemas.ts` 的 28 个 `HookInputSchema` 权威定义，补全 **28 个类型**（`BaseHookInput` + 27 个具体事件类型：`PreToolUse/PostToolUse/PostToolUseFailure/PermissionRequest/PermissionDenied/Notification/UserPromptSubmit/SessionStart/SessionEnd/Setup/Stop/StopFailure/SubagentStart/SubagentStop/PreCompact/PostCompact/TeammateIdle/TaskCreated/TaskCompleted/Elicitation/ElicitationResult/ConfigChange/InstructionsLoaded/WorktreeCreate/WorktreeRemove/CwdChanged/FileChanged`），字段对齐上游 schema（`hook_event_name/tool_name/tool_input/tool_response/tool_use_id`、`reason`、`message/title/notification_type`、`stop_hook_active/agent_id/agent_transcript_path/agent_type` 等）；
- **顺带补全**：`PermissionUpdate`/`PermissionUpdateDestination`/`PermissionRuleValue`/`PermissionBehavior` 类型（hooks.ts L105/L4163 引用）与 `PermissionDecisionClassification` 枚举——导出链打通后不存在类型缺失。

**验证结果**：

| 指标            | 修复前 | 修复后              |
| --------------- | ------ | ------------------- |
| hooks.ts 错误数 | 214    | **190**（净减 24）  |
| 全库 tsc 总数   | 1984   | **1953**（净减 31） |

- 25 个 TS2305 Hook\*Input 缺失错误全部消除，无新增错误（+1/-0 边角差异为 PermissionUpdate 类型从原缺失变为可用）。
- 导出链完整：`coreTypes.ts`（`export * from './coreTypes.generated.js'`）→ `agentSdkTypes.ts`（`export * from './sdk/coreTypes.js'`）→ `hooks.ts`。

### ✅ 复核 #2 — `PermissionDecisionClassificationSchema` 枚举（未检出问题）

第五轮记录 engine 侧 decision 枚举缺 `'user_temporary'` / `'user_permanent'`。本轮实测复核：

- `src/entrypoints/sdk/coreSchemas.ts` L303 的 `PermissionDecisionClassificationSchema` **已是 3 值枚举**：`['user_temporary', 'user_permanent', 'user_reject']`，describe 文案与上游一致（"user_temporary for allow-once, user_permanent for always-allow... vocabulary matches tool_decision OTel events"）；
- `src/utils/permissions/PermissionPromptToolResultSchema.ts` 亦为 3 值枚举；
- `src/services/tools/toolExecution.ts` / `src/hooks/toolPermission/permissionLogging.ts` 的运行时分类逻辑均已生成/消费 3 值（`session/localSettings/userSettings` 分支 → temporary/permanent）；
- 第五轮记录的"本地生成的 decision 枚举缺 2 值"在本工程引擎侧**不存在**——可能是第五轮扫描了已裁剪/生成物路径的误判，或早已修复。`coreTypes.generated.ts` 中新增的 `PermissionDecisionClassification` 类型亦为 3 值，与 schema 对齐。

**结论**：本项无需修复；保留记录以防后续出现第二种 decision 枚举定义。

## 2026-08-04 — 第五轮实测核验（第四轮误判修正 + 全库扫描新增问题）

对第四轮记录逐项复测（含上游 `claude_code_src` 对照），**修正第四轮 1 项误判**，并新增 2 项此前未记录的重大问题。

### 🔴 第四轮修复 #1 误判修正 — sourcemap 泄漏为全库级 + 上游同源

第四轮仅删除 `src/tools/MCPTool/UI.tsx` 一处内联 base64 sourcemap 即宣告修复，本轮全库扫描实测：

- **本地 499 个 .tsx 文件末行全部带 `//# sourceMappingURL=data:application/json;...` 内联 base64**（`.ts` 文件 0 个；泄漏行均独立成行、位于文件末行 `}` 之后）；
- **上游同源**（`claude_code_src/src`）同类泄漏 **552 处**（更多）——这是上游源码的既有状态，非 MiniClaude 本地引入的缺陷；
- 第四轮只删 1/499 处，**制造了与上游无关的独立 diff**（`git diff src/tools/MCPTool/UI.tsx` 实测仅删该行），实质为无效修复且破坏上游一致性。

**结论**：该项修复**作废**（维持现状即可，不恢复也不继续删）。若需根治应在上游统一处理，本地逐删 499 处反而会全面脱离上游。建议在 `.gitignore` 或提交规范层面约束"不得将构建产物回写源码"。

### 🐛 新增问题 #1 — `src/utils/hooks.ts` 引用 23 个不存在的 `Hook*Input` 类型

上游 `entrypoints/sdk/coreSchemas.ts` 共声明 **28 个 HookInputSchema**：`Base/PreToolUse/PermissionRequest/PostToolUse/PostToolUseFailure/PermissionDenied/Notification/UserPromptSubmit/SessionStart/Setup/Stop/StopFailure/SubagentStart/SubagentStop/PreCompact/PostCompact/TeammateIdle/TaskCreated/TaskCompleted/Elicitation/ElicitationResult/ConfigChange/InstructionsLoaded/WorktreeCreate/WorktreeRemove/CwdChanged/FileChanged/SessionEnd`。

本地 `hooks.ts` 仅映射 5 个（`PreToolUse/PostToolUse/PermissionRequest/PermissionDenied/Notification`），**其余 23 个类型缺失**，但 `hooks.ts` 内 6 处使用点引用其中不存在的类型：

- L3460 `PostToolUseHookInput`（字段：`hook_event_name/tool_name/tool_input/tool_response/tool_use_id` + 基础字段）
- L3545 `PermissionDeniedHookInput`（含 `reason`）
- L3579 `NotificationHookInput`（含 `message/title/notification_type`）
- L3670 `StopHookInput | SubagentStopHookInput`（含 `stop_hook_active/agent_id/agent_transcript_path/agent_type` 等）

该问题此前 1–4 轮均未记录。修复需补全 23 个类型声明或改用上游 `HookInputSchema` 推导（上游 schema 即为权威来源）。

### 🐛 新增问题 #2 — `PermissionDecisionClassificationSchema` 枚举过时

上游 `PermissionDecisionClassificationSchema` 现为 **3 值枚举**：`'user_temporary' | 'user_permanent' | 'user_reject'`（与 tool_decision OTel 事件词表对齐）。本地生成的 decision 枚举缺 `'user_temporary'` / `'user_permanent'` 两个新值（仅保留旧的 `user_reject` 语义，注释仍描述为"allow once / always-allow / deny"，与上游 describe 一致但实际缺值）。需重新生成或补全枚举。

### ✅ 第四轮其余修复复验通过

| #   | 修复                       | 复验                                                                                     |
| --- | -------------------------- | ---------------------------------------------------------------------------------------- |
| 2   | mcpb API 断裂              | ✅ `helpers.ts` 改用 `McpbManifestAny` + `vAny.McpbManifestSchema`（L1/L15），与上游一致 |
| 3   | `.extracted/` 入 gitignore | ✅ `.gitignore` L78 存在                                                                 |

### 📌 上游 SDK 类型体系差异（顺带确认，非缺陷）

- 上游 `sdk/coreTypes.ts` 是**重新导出壳**（`export * from './coreTypes.generated.js'` + HOOK_EVENTS 常量数组 27 项）；本地无 `.generated` 生成体系，SDK 类型为独立生成——因此本地与上游在 SDK 类型面上天然有差异，`PermissionUpdate` 等本地类型不受影响（`src/types/permissions.ts` L88/L98 存在 `PermissionUpdate`/`PermissionUpdateDestination`，正常）。
- 上游 `agentSdkTypes.ts` 头部 `import type { CallToolResult, ToolAnnotations } from '@modelcontextprotocol/sdk/types.js'`→ 本地对应 MCP SDK import 已修复（与第四轮 mcpb 修复同源）。

### 📌 未变项（保持前几轮结论）

- claude-api 文档目录缺失（38 处死引用）、`@ant/computer-use-mcp` 未声明（17 处错误）、`registry.ts`/`controlTypes.ts`/`sdkUtilityTypes.ts`/`initReplBridge.ts`/`voice.ts` 仍缺失——本轮复测 `Test-Path` 全部 False，与第四轮一致。

### 🔍 补充扫描 — 工程治理层面问题（同轮追加，非缺陷类但影响可维护性）

1. **`tsconfig.json` 关闭 strict 模式（`"strict": false`）** — 项目完全关闭 TypeScript 严格模式（未单独开启 `strictNullChecks`/`noImplicitAny`），这解释了 1984 个 tsc 错误下项目仍能运行的现状——大量类型漏洞被掩盖。建议至少先开 `strictNullChecks` 逐步收敛。
2. **双锁文件并存且均被 git 跟踪** — `bun.lock` 与 `package-lock.json` 同时存在且都被 `git ls-files` 跟踪；上游 `claude_code_src` **无任何锁文件**（两项 `Test-Path` 均 False）。`package.json` scripts 全部用 `bun` 运行，与 `package-lock.json`（npm）矛盾——bun + npm 混用易致 `node_modules` 与锁文件不一致、CI 复现失败。建议删除 `package-lock.json` 并统一包管理器。
3. **无 typecheck / lint 脚本** — `package.json` scripts 无 `typecheck` / `lint` / `check` 任何一项，质量门禁缺失，1984 个错误无法在 CI 拦截。
4. **`console.log` 125 处（`src/cli/handlers/plugins.ts` 37 处、`src/services/trace/traceCommands.ts` 31 处密集）** — 多为调试残留，建议迁移到统一日志封装。
5. **TODO/FIXME/HACK/XXX 注释 390 处** — 待办积累较多，建议收敛入 backlog。
6. **`@ts-ignore/@ts-expect-error` 14 处** — 与上游 13 处基本同源（集中在 `src/ink/ink.tsx` 6 处、`src/ink/render-to-screen.ts` 5 处），非本地引入异常；但 hooks.ts 缺失的 23 类型（见上文新增 #1）主要依赖此类抑制掩盖。
7. **健康项** — `debugger` 语句 0 处；`.js/.css/.html/.mjs` 无内联 sourcemap 泄漏（泄漏仅限 .tsx 构建产物，见上方误判修正）。

## 2026-08-03 — 第四轮实测核验（修复收尾 + 复制可行性判定）

对第三轮记录逐项复测，完成 3 项实际修复，并对 2 个"可恢复"文件做了复制实测，结论修正为**不可恢复**。

### ✅ 本轮实际修复（3 项）

| #   | 问题                          | 修复方式                                                                                   | 验证                   |
| --- | ----------------------------- | ------------------------------------------------------------------------------------------ | ---------------------- |
| 1   | MCPTool/UI.tsx sourcemap 泄漏 | 删除 L403 内联 base64 `//# sourceMappingURL`（用 grep 二次确认）                           | ✅ 已删除              |
| 2   | `@anthropic-ai/mcpb` API 断裂 | `helpers.ts` 改用 `McpbManifestAny` + `vAny.McpbManifestSchema`；`mcpbHandler.ts` 同步修正 | ✅ tsc 该两文件 0 错误 |
| 3   | `.extracted/` 未入 gitignore  | `.gitignore` L78 新增 `.extracted/`                                                        | ✅ 已忽略              |

### 🔴 复制实测结论修正 — 2 个"上游可恢复"文件实际不可恢复

第三轮判定 `src/bridge/initReplBridge.ts` 与 `src/services/voice.ts` 可"从上游复制"，本轮实测复制后**引入 +26 错误**，已回退：

| 文件                           | 复制后新增错误 | 失败原因                                                                                                                                                                                                                                                                                                                      |
| ------------------------------ | -------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `src/bridge/initReplBridge.ts` | 24             | 引用 8 个本地已裁剪的桥模块（`./debugUtils.js` `./envLessBridgeConfig.js` `./pollConfig.js` `./remoteBridgeCore.js` `../assistant/index.js` 等缺失；`bridgeConfig`/`bridgeEnabled`/`createSession`/`replBridge`/`sessionIdCompat`/`types` 缺导出成员）；另连带 `OAuthTokens.expiresAt`、`BetaImageBlockParam` 等 SDK 类型漂移 |
| `src/services/voice.ts`        | 3              | 依赖 `audio-capture-napi` 未安装（本地与上游均无）；且 **0 个消费者**——`useVoice.ts` 实际使用禁用桩 `voiceStreamSTT.ts`（`connectVoiceStream` 抛 "Voice mode not available"），语音功能已被裁剪                                                                                                                               |

**结论**：这两个文件与本地已裁剪功能深度绑定，恢复无意义且破坏编译；维持缺失状态，UPDATES.md 第三轮"从上游复制"建议**作废**。

### 📌 未变化项（与第三轮一致）

- `claudeApiContent.ts` 引用的 `./claude-api/**/*.md`（38 处）仍缺失——文件被 `claudeApi.ts` 以动态 `import()` 消费（`/claude-api` 命令），属功能不完整而非纯死代码；
- `@ant/computer-use-mcp` 上游同样残缺（10 文件、无 executor.ts/subGates.ts/package.json），且本地 8 处 import 横跨 6 文件，shim 声明工作量大，未在本轮处理；
- `src/commands/registry.ts`、`src/entrypoints/sdk/controlTypes.ts`、`src/entrypoints/sdk/sdkUtilityTypes.ts` 等悬空引用仍缺失；
- tsc 错误总量仍约 2000 上下（非本轮引入）。

## 2026-08-03 — 缺失文件修复验证（第三轮，逐项核验 + 新问题扫描）

本轮对 UPDATES.md 第二轮的每项结论做 `Test-Path` / `tsc` 实测核验，并扫描新增问题。核心结论：**@ant 系列依赖问题比原记录更复杂**——`computer-use-mcp` 源码已在 `node_modules`（残缺），但缺 `package.json` 元数据导致 TS 无法解析；3 个附属包（`computer-use-input` / `computer-use-swift` / `claude-for-chrome-mcp`）本地与上游均只有源码、无元数据。

### 第三轮逐项核验结果

| #   | 关注项                         | 第二轮记录                | 第三轮实测                                                                                               | 结论                      |
| --- | ------------------------------ | ------------------------- | -------------------------------------------------------------------------------------------------------- | ------------------------- |
| 1   | P0-2 十文件                    | ✅ 已修复                 | 全部 `Test-Path` True                                                                                    | ✅ 保持已修复             |
| 2   | `src/bridge/initReplBridge.ts` | ❌ 待从上游复制           | `Test-Path` False                                                                                        | ❌ 仍缺失                 |
| 3   | `src/services/voice.ts`        | ❌ 待从上游复制           | `Test-Path` False                                                                                        | ❌ 仍缺失                 |
| 4   | `@ant/computer-use-mcp` 声明   | ❌ 未在 package.json 声明 | 仍无声明；`node_modules` 有残缺源码 10 文件（无 executor.ts / subGates.ts / package.json），上游同样残缺 | ❌ 未修复（比记录更复杂） |
| 5   | `@ant/computer-use-input`      | 未记录                    | 本地 + 上游均只有 `js/index.js` 单文件，无 package.json / types                                          | ❌ 缺失                   |
| 6   | `@ant/computer-use-swift`      | 未记录                    | 本地缺失；上游仅 `js/index.js` 单文件                                                                    | ❌ 缺失                   |
| 7   | `@ant/claude-for-chrome-mcp`   | 未记录                    | 本地缺失；上游有 8 个 .ts 源码但无 package.json                                                          | ❌ 缺失                   |
| 8   | `@ant` 相关 tsc 错误           | 9 处 TS2307               | 实测 17 处（含 3 个缺失包 + mcpb API 断裂）                                                              | 🔶 超原记录               |
| 9   | tsc 错误总数                   | 1984                      | 实测 1984（一致）                                                                                        | ✅ 一致                   |
| 10  | TS2307 计数                    | 214                       | 实测 214（一致）                                                                                         | ✅ 一致                   |
| 11  | claudeApiContent 死代码        | ❌ 未修复                 | 文件存在、`claude-api` 目录不存在                                                                        | ❌ 仍存在                 |
| 12  | P1 registry.ts                 | 不存在                    | `Test-Path` False                                                                                        | ❌ 仍不存在               |
| 13  | P2/P3                          | 未修改                    | `src/Tool.ts` 存在；`StatusLine.tsx` 实际在 `src/components/StatusLine.tsx`（记录路径不精确但文件存在）  | 🔶 未修改                 |
| 14  | MCPTool sourcemap 泄漏         | L403 属实                 | 第四轮已删除（见下方第四轮记录）                                                                         | ✅ 已修复                 |

### 🐛 新发现问题（第三轮扫描，未在第二轮记录）

1. **`@anthropic-ai/mcpb` API 断裂（4 个 TS 错误）** — 新版 mcpb 改名导致：
    - `src/utils/dxt/helpers.ts`：`McpbManifest` → 应为 `McpbManifestAny`；`McpbManifestSchema` 不存在
    - `src/utils/plugins/mcpbHandler.ts`：`McpbManifest` / `McpbUserConfigurationOption` 均不存在
2. **`@ant/computer-use-mcp/src/index.ts` 引用两个缺失模块**：`./executor.js`（被 7 个类型 import 消费）与 `./subGates.js`（导出 `ALL_SUB_GATES_OFF`/`ALL_SUB_GATES_ON`）——`node_modules` 内 10 个源文件不含二者，`.extracted/` 备份（同为 10 文件）也没有，两份拷贝完全一样，均缺这 2 个模块；类型面（`ComputerExecutor`、`CuSubGates` 等）无法解析。
3. **@ant 错误实际 17 处**（第二轮记录为 9 处 TS2307）：TS2307 × 6（computer-use-mcp 主包+子路径+3 附属包）+ mcpb TS2305/TS2339/TS2724 × 4 + 其他。
4. **`.extracted/` 备份目录未入 gitignore** — 根目录存在 `.extracted/`（10 文件 / 0.2MB，提取的 `@ant/computer-use-mcp` 源码备份），`.gitignore` 未忽略，易被误提交。建议删除或加入 `.gitignore`。
5. **`src/utils/computerUse/` 15 个文件 + `ComputerUseApproval` 4 处文件共 28 处 `@ant/` 引用** — 全部消费 `@ant/computer-use-mcp`，是修复元数据后的实际编译依赖面（tsc 报错仅 17 处是因为类型缺失导致连锁解析失败）。
6. **tests 目录仅 6 个顶层测试文件**（`tests/*.test.ts`），而 `test/` 与 `tests/` 下子目录众多——测试覆盖率结构待确认（非错误，记录在案）。
7. **git status 32 个变更文件** — 当前工作区有未提交改动（含本轮 UPDATES.md 修改），无 `@ant` node_modules 变更在列（确认此前未误改）。

### 错误类型分布（1984 总量，实测）

| 错误码 | 数量 | 主要集中              |
| ------ | ---- | --------------------- |
| TS2339 | 612  | 属性不存在（含 mcpb） |
| TS2322 | 319  | 类型不匹配            |
| TS2307 | 214  | 找不到模块            |
| TS2345 | 192  | 参数类型              |
| TS2367 | 165  | 比较类型不重叠        |
| TS2554 | 125  | 参数数量不符          |
| TS2305 | 84   | 模块无导出成员        |
| TS2315 | 58   | —                     |
| 其他   | ~300 | —                     |

## 2026-08-02 — 缺失文件修复验证（第二轮，含上游源码对照）

本轮使用 `D:\Code\AI\ClaudeCode\claude_code_src`（上游 Claude Code 2.1.88 完整源码，1902 个文件）做参照，对所有缺失文件进行名称核对，并复跑 `npx tsc --noEmit` 实测。

### P0-2（原始问题：10 个文件被 .gitignore/.npmignore 排除导致缺失）— ✅ 已修复（复验通过）

10 个文件全部存在（`Test-Path` 逐一验证为 `True`）：

| #   | 文件                                    | 状态      |
| --- | --------------------------------------- | --------- |
| 1   | `src/types/message.ts`                  | ✅ 已存在 |
| 2   | `src/types/messageQueueTypes.ts`        | ✅ 已存在 |
| 3   | `src/types/tools.ts`                    | ✅ 已存在 |
| 4   | `src/constants/querySource.ts`          | ✅ 已存在 |
| 5   | `src/types/utils.ts`                    | ✅ 已存在 |
| 6   | `src/types/statusLine.ts`               | ✅ 已存在 |
| 7   | `src/types/fileSuggestion.ts`           | ✅ 已存在 |
| 8   | `src/types/notebook.ts`                 | ✅ 已存在 |
| 9   | `src/utils/protectedNamespace.ts`       | ✅ 已存在 |
| 10  | `src/commands/agents-platform/index.ts` | ✅ 已存在 |

### ⚠️ 根因修正 — 缺失文件并非"被排除"，而是"悬空引用"

上游对照 + git 历史核验推翻了原"文件被 `.gitignore`/`.npmignore` 排除"的根因判断：

- `.gitignore` **未排除** `src/` 下任何文件，`.npmignore` 不存在；
- `git log --all` 显示 23 个缺失文件 **从未入库**（`NEVER`），唯一例外 `src/utils/secureStorage/index.ts` 曾在 commit `561531e` 入过库而后删除；
- 第三波排查中大量文件（`tools/REPLTool`、`utils/computerUse/*` 等）**本地实际存在**，仅因 tsc 错误列表被误判为缺失。

**真实情况**：MiniClaude 是裁剪官方功能的私有 fork，其私有改造代码中保留了大量对**已裁剪模块 / 不存在模块**的 import（悬空引用），这些文件在上游源码中同样不存在。

### 第二波缺失文件（UPDATES.md 原记录 14 个）— ❌ 未修复，且上游也不存在

逐一与上游 `claude_code_src/src` 对照，**14 个文件在上游全部不存在**（`compare-with-upstream.py` 全 NO）。这些是悬空引用，**无法从上游恢复**，需私有重建或删除引用方：

| 缺失文件（本地 + 上游均无）                                      | 引用方示例                                        |
| ---------------------------------------------------------------- | ------------------------------------------------- |
| `src/commands/plugin/types.ts` / `unifiedTypes.ts`               | ManagePlugins / UnifiedInstalledCell 等（8 处）   |
| `src/components/agents/new-agent-creation/types.ts`              | CreateAgentWizard + wizard-steps 12 个组件        |
| `src/components/FeedbackSurvey/utils.ts`                         | FeedbackSurvey / useFeedbackSurvey 等 6 处        |
| `src/components/messages/UserGitHubWebhookMessage.tsx`           | UserTextMessage（2 处）                           |
| `src/components/messages/SnipBoundaryMessage.tsx`                | Message（2 处）                                   |
| `src/tasks/LocalWorkflowTask/LocalWorkflowTask.ts`               | BackgroundTasksDialog / tasks.ts / tasks/types.ts |
| `src/cli/handlers/ant.ts`                                        | main.tsx 第 4215-4299 行（9 处）                  |
| `src/entrypoints/sdk/controlTypes.ts`                            | 10 处（print / transports / agentSdkTypes 等）    |
| `src/entrypoints/sdk/sdkUtilityTypes.ts`                         | 3 处（coreTypes / emptyUsage / logging）          |
| `src/keybindings/types.ts` / `Spinner/types.ts` / `mcp/types.ts` | 4+3+2 处                                          |
| `src/unifiedTypes.ts` / 顶层 `src/types.ts`                      | 大量 `./types.js` 引用                            |

### 新发现第三波：main.tsx 引用的 8 个"幽灵模块" — ❌ 上游也不存在

`src/main.tsx` 引用的以下模块本地与上游**均不存在**（同样是悬空引用，`find-upstream-recoverable.py` 输出仅 1 个可恢复）：

| 引用段   | 缺失模块                                                                                                                                                                                   |
| -------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| main.tsx | `./utils/sdkHeapDumpMonitor` `./utils/sessionDataUploader` `./utils/ccshareResume` `./utils/eventLoopStallDetector` `./assistant/index` `./assistant/gate` `src/cli/up` `src/cli/rollback` |

### ✅ 上游存在、本地缺失、且被代码实际引用的文件（可恢复，仅 2 个）

> ⚠️ **已废弃（第四轮推翻）**：下表 2 个文件经复制实测均不可恢复，详见上方第四轮「复制实测结论修正」。保留此表仅作历史记录。

| 缺失文件（上游 ✅）            | 引用方                      | 建议       |
| ------------------------------ | --------------------------- | ---------- |
| `src/bridge/initReplBridge.ts` | `src/cli/print.ts`（L3894） | 从上游复制 |
| `src/services/voice.ts`        | `src/hooks/useVoice.ts`     | 从上游复制 |

> 说明：`src/utils/teleport/environmentSelection.ts` 上游存在，但其引用方 `RemoteEnvironmentDialog.tsx` 是本地私有组件，恢复需一并核对，未列入"可直接复制"。

### 缺失的 npm 依赖 — 🔶 部分修复

| 依赖                                                          | 状态                                                                                                                  |
| ------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------- |
| `@opentelemetry/api`（含子路径）                              | ✅ 已修复：`package.json` 已声明（^1.9.1），`node_modules` 已安装                                                     |
| `image-processor-napi`                                        | ✅ 已修复：`package.json` 已声明（^0.0.1），已安装                                                                    |
| `@ant/computer-use-mcp`（含 `/types` `/sentinelApps` 子路径） | ❌ 未修复：未在 `package.json` 声明，`node_modules` 无，9 处 TS2307（computerUse/\* 5 处 + ComputerUseApproval 4 处） |

### claude-api 文档路径引用（死代码）— ❌ 未修复

`src/skills/bundled/claudeApiContent.ts` 引用 `./claude-api/.../*.md` **38 处**（原记录 26，实际更多），且 `src/skills/bundled/claude-api/` 目录**不存在**（上游也不存在）。全部为死代码引用，建议删除该文件或整体移除技能引用。

### P4（tsc 错误数，实测）— ❌ 未修复

- `npx tsc --noEmit` 完整运行无崩溃，实测 **1984 个 TS 错误**（较原记录 1997 略降，差异为 opentelemetry 依赖修复）。
- 其中 **TS2307（找不到模块）= 214 个，118 个唯一缺失模块**（`analyze-ts2307.py` 统计）。
- 主要缺失模块分布：`./types.js`（45 处，集中在 commands/plugin）、`../types.js`（12 处，agents/new-agent-creation）、`./cli/handlers/ant.js`（9 处）、`src/entrypoints/sdk/controlTypes.js`（7 处）、`./utils.js`（6 处，FeedbackSurvey）等。

### P1 / P2 / P3 — ⏳ 仍未处理（保持开放）

- **P1**：`src/commands/registry.ts` 静默 fallback —— 本轮验证 `src/commands/registry.ts` **不存在**（`Test-Path` False），需确认是否相关。
- **P2**：死代码 / 冗余导出（`src/Tool.ts` 存在）—— 未修改。
- **P3**：`StatusLine.tsx` 热重载接线 —— 文件存在，未修改。

### MCPTool sourcemap 泄漏 — 记录属实

`src/tools/MCPTool/UI.tsx` 第 403 行含内联 base64 `//# sourceMappingURL=data:application/json;...`（已 grep 实测确认）。构建产物泄漏进源码，建议删除。

### 复验命令

```powershell
# 1. 确认 10 文件全部存在
$files = @("src\types\message.ts","src\types\tools.ts","src\constants\querySource.ts","src\types\utils.ts","src\types\statusLine.ts","src\types\fileSuggestion.ts","src\types\messageQueueTypes.ts","src\types\notebook.ts","src\utils\protectedNamespace.ts","src\commands\agents-platform\index.ts")
$files | Where-Object { -not (Test-Path $_) }   # 应无输出

# 2. 类型检查（应无崩溃，统计错误数）
npx tsc --noEmit 2>&1 | findstr /C:"error TS" | Measure-Object

# 3. 统计 TS2307 缺失模块
npx tsc --noEmit 2>&1 | findstr /C:"error TS2307" | Sort-Object -Unique > tsc-ts2307-latest.txt

# 4. git 历史核对缺失文件是否入库
git log --all --oneline -- src/keybindings/types.ts   # 应输出空（NEVER）

# 5. 上游对照
python scripts/compare-with-upstream.py   # 本地 vs claude_code_src 缺失对照
python scripts/diff-upstream-tree.py      # 目录树级差异（上游 1902 / 本地 1856）
```
