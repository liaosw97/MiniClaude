# 网关价格表：从接口取价，配置兜底

> 日期：2026-11-23　状态：P1、P2 已实现并实测（P1 已提交；P2 与本文同步提交）
> 范围：OpenAI 兼容 provider 的成本估算（`getModelCosts` → `cost-tracker`）

## 1. 目标与非目标

**目标**：成本显示所用单价（输入未命中 / 输入命中 / 输出 / 缓存写入）尽可能来自网关接口，
而不是手写在 `settings.json` 里；峰谷两套价同样来自接口。接口拿不到的项，回落到配置。

**非目标**：不做账单对账自动化（已有 `bun run billing:gateway`）；不做压缩/前缀优化决策。

## 2. 接口能力（实测，2026-11-23）

| 端点 | 提供 | 备注 |
|---|---|---|
| `GET /api/pricing` | `billing_mode`、`billing_expr`（含峰/谷两分支系数）、`enable_groups`、经典倍率 | 分档模型的**两套价**都在表达式里 |
| `GET /api/ratio_config` | `model_ratio` / `completion_ratio` / `cache_ratio` / `create_cache_ratio` / `model_price` / `group_ratio` / `user_group_ratio` | 经典倍率模型直接可算；含分组倍率 |
| `GET /api/log/token` | 逐请求 `quota`、`raw_cost`、`group_ratio`、`use_group`、`matched_tier` | 用于标定 `unit`；固定最近 100 条，忽略翻页 |
| `GET /api/usage/token` | 累计 quota | 汇率校验（500000 quota = $1） |

**两个硬边界**：
1. 接口**没有**「当前是峰还是谷」字段（`/api/pricing/current`、`/api/model/ratio` 等均返回 CF Worker 空结果）。
   所以：窗口与两套价来自接口，**时刻判定在本地**。
2. `billing_expr` **没有**日历条件。节假日只能本地叠加，并通过账单回放验证（见 §6）。

## 3. 计价模型

```
USD/百万 token = 系数 × group_ratio × unit(billing_mode) × 2      // 2 = 1e6 / 500000
```

| 组成 | 来源 | 说明 |
|---|---|---|
| 系数 | `/api/pricing` 的 `billing_expr` 两分支 / `ratio_config` 的 `model_ratio` 等 | 分档模型：条件分支=峰、else 分支=谷 |
| `group_ratio` | `ratio_config.group_ratio`，组名取自账单的 `use_group` | 实测 deepseek 组 0.25、claude 组 0.35 |
| `unit` | **从账单学**：`(quota / raw_cost) ÷ group_ratio`，按 `billing_mode` 取中位 | 实测 `tiered_expr`=0.5、经典=1.0 |

**为什么 `unit` 必须从账单学**：转售方在 `tiered_expr` 路径上叠加了自己的折扣计价，
官方 API 没有这层，也没有文档。写死会随对方规则漂移；学习 + 记录样本数与学习时间，
才能让偏差可被发现。已确认这一条不需要向网关求证。

### 2.1 已知缺口（必须显式处理，不得推导）

| 缺口 | 影响 | 当前处理 |
|---|---|---|
| `gpt-6.1-sol` 的 `enable_groups` 是 `["2","16"]`，映射不到 `group_ratio` 里的组名（`gpt_pro` / `gpt_稳定`） | 分组倍率差 1.4 倍 | **已定**（2026-11-28）：用户确认该 token 用 `gpt_pro` = 0.25；接口侧读不到 token 自己的分组（`/api/token`、`/api/user/self`、`/api/log/self` 用 API 令牌一律 `401 未登录`），所以这条只能由用户提供 |
| `gpt-6.1-sol` 的 expr 按 `len` 分档（272k 两段） | 需要按请求 prompt 总长选档 | **已支持**（2026-11-29，P-A）：`AdapterPricing.lengthTiers`（`aboveTokens` + 四档单价，**不是**倍率——两段系数 miss×2 / out×1.5 不统一）；解析器识别 `len <= N` / `len < N`，反向写（`len > N`）或三档以上仍显式 `unsupported`；`pricing:verify` 用账单自己的 `prompt_tokens` 选档，档位判错即 `mismatch`。剩余前提：用户侧要在 `models.gpt-6.1-sol.pricing` 里补一条 `lengthTiers` 才真正生效 |
| 两个无账单 provider 的价目（`gpt-6.1-sol` / `claude-sonnet-5-5`） | 没有账单可标定，只能按接口系数算推导价 | **已按配置落实**（2026-11-28）：写进 `providers.<name>.models.<id>.pricing`（含不带 `[1m]` 的别名键）；`claude-sonnet-5-5` 根本不在 `/api/pricing`，只用 `ratio_config`（`1 / 5 / 0.05`），`create_cache_ratio` 为空 → 缓存写按网关自己的 `cc = 1.25 × p` 惯例补 **0.875**。放配置而非代码的理由：换中转站后这组常量整体作废 |
| `providers.claude` 是 `type: "anthropic"` | anthropic 路径共用同一个 `AnthropicAdapter`，它不实现 `getPricing`，成本走内置 `MODEL_COSTS`（`claude-sonnet-5-5` 不在表里）| **配置惰性，决定就这样放着**（2026-11-28 用户决定）：`models.claude-sonnet-5-5[1m].pricing` 已写入但读不到；该 provider 目前上游 502/503，没有真实请求可显示成本。要启用时两条路——改 `type` 为 `openai-compatible`，或手写 `pricing-cache/claude.json` 快照 |
| `/api/log/token` 固定最近 100 条、忽略翻页 | 久未使用的模型可能学不到 `unit` | 借用同 `billing_mode` 的 `unit`，快照里标 `derived: true` |
| 价目来源重复（`settings.pricing` provider 级） | 该组价只对 `deepseek-v4.1-flash` 正确；对 `glm-5.3-flash` 真值不同。快照在时被遮蔽，快照丢失则静默错价 | **已消失**：2026-11-27 本机 settings 里已无任何 `pricing`，快照成为单一来源；丢失则显示 0 + 「无价格来源」提示（P5） |
| **provider 改名 → 快照键失配**（实测 `keketoken` → `deepseek`） | 运行时按 settings 的 provider 名查快照，旧 `keketoken.json` 无人引用、`deepseek` 一无所有 → **成本静默显示 0**（价格链断了，不是错价）；`pricing:verify` 直接报「settings 里没有 provider `keketoken`」 | **已处理**：`--provider deepseek` 重新标定（100 条账单回放 ok 100 / mismatch 0）；脚本默认 provider 改为 `--provider` > `settings.activeProvider` > 第一个 provider，不再写死名字；旧 `keketoken.json` 已删除 |
| 接口没有「当前档位」字段 | 峰谷判定必须本地做 | 窗口与倍率来自 expr，时刻判定本地（`pricing-tiers.ts`） |

## 3.1 决策记录

| 日期 | 决策 | 依据 |
|---|---|---|
| 2026-11-23 | `unit` 缺样本时**按 mode 取实测默认，绝不跨 mode 借用** | 实测 `ratio` = 1.0、`tiered_expr` = 0.5；跨 mode 借会稳定差 2 倍（实测到了：glm 被算成 $0.1/M 而非 $0.20/M）|
| 2026-11-28 | 脚本默认 provider **不写死**：`--provider` > `settings.activeProvider` > 第一个 provider | provider 改名（`keketoken` → `deepseek`）后写死的默认值让 `pricing:verify` 直接失败（`settings 里没有 provider`），`pricing:sync` 也会把快照写到没人读的文件名上；运行时按名字查快照 → 成本静默归零 |
| 2026-11-28 | 无账单 provider 的价目写成 **配置**（`providers.<name>.models.<id>.pricing`），不写进代码、不进快照 | 这些数字全部依存于当前中转站的 `billing_expr` / `group_ratio` / `unit`；换站即整体作废，放仓库里会变成过期的「事实」。快照只收录 `pricing:verify` 能回放核对的价，推导价不进快照 |
| 2026-11-23 | 快照按 **settings 的 provider 名**查 | `adapter.providerName` 是常量 `'OpenAI Compatible'`，拿它查文件名永远 miss（快照会静默失效）|
| 2026-11-23 | `unit` 从账单学，不向网关求证 | 用户确认：`tiered_expr` 那层 0.5 是**转售方的折扣计价**，官方 API 没有，接口也不给 |
| 2026-11-23 | 快照优先、`settings.pricing` 兜底 | 用户要求「接口拿不到才走配置」 |
| 2026-11-23 | 不逐请求调接口 | `getModelCosts` 是同步热路径；网络调用会把成本计算变成可失败路径 |
| 2026-11-23 | 缺分组/缺样本时拒绝推导 | 宁可显示 0 并提示「未标定」，也不写一个可能差 2 倍的价 |
| 2026-11-23 | 回放核对 = 真实账单 fixture 离线回归 + CLI 兜底 | fixture 让「价格链、档位窗口」的错在 CI 就红；CLI 负责发现网关侧实际变化 |
| 2026-11-23 | 价目来源做成**开关 + 遮蔽告警**，不只做「静默快照优先」 | 「改了 settings 不生效也没提示」是最难排的坑；告警文案直接给出逃生口 `pricingSource: "config"` |
| 2026-11-23 | 遮蔽判定用**相对容差 1e-3**，不用精确相等；并同时比较币种/档位/时区 | 实测同一组价：配置 `0.25/0.005/1.0` vs 快照 `0.249998/0.005/0.999993`（相对差 8e-6）。来源是 `unit` 学自 `quota/raw_cost` **中位数**而 `quota` 是**取整值**，加 6 位存储舍入；fp64 精度 2.2e-16 与之相差 10 个数量级，**不是浮点误差**。1e-3 比噪声高 ~120 倍、又远低于任何需在意的改价 |
| 2026-11-23 | 快照过期只提示、不失效 | 过期价仍比 0 成本有用；静默降为 0 会让「成本显示为 0」那个原始 bug 复现 |
| 2026-11-29 | 长度档存**四档单价**，并采用「base = `len <= N` 常规价」的方向 | 网关这两段系数不是统一倍数（miss×2 / hit×2 / out×1.5 / write×2），用 `multiplier` 表达会算错输出价；base 取常规价则只写基础价的旧配置行为逐位不变（与分时档位「base = 窗口外价」方向相反，已写进 `types.ts#PricingLengthTier` 注释）|

## 4. 运行时数据流

```
pricing:sync ──(/api/pricing + /api/ratio_config + /api/log/token)──▶ ~/.claude/pricing-cache/<provider>.json
                                                                          │
getModelCosts(model, usage) ──▶ 读快照（同步、内存缓存） ──▶ 命中 → 求值出单价
                                            │
                                            └─ 未命中/无快照 → adapter.getPricing(model)（settings 静态价）
                                                              └─ 仍无 → 0 成本 + 「未标定」标记
```

不允许逐请求访问网络：`getModelCosts` 是同步热路径。

**P4 开关**：`adapterConfig.pricingSource` 默认 `"snapshot"`（上图行为）；设 `"config"` 则**跳过第一层**，只用 `settings.pricing`。
快照存在时会**遮蔽** `settings.pricing`：改配置不生效且无任何提示，所以价格**真的不同**（超出 1e-3 相对容差，见 §3.1）时告警一次，并给出 `pricingSource = "config"` 的写法；两边在标定噪声内一致则静默——那本来就不是「你的改动没生效」值得报警的情形。

## 5. 快照格式

```jsonc
{
  "schemaVersion": 1,
  "provider": "keketoken",
  "host": "api.keketoken.com",
  "fetchedAt": "2026-11-23T02:40:00.000Z",
  "quotaPerUsd": 500000,
  "group": { "name": "deepseek", "ratio": 0.25 },
  "models": {
    "deepseek-v4.1-flash": {
      "source": "expr",
      "currency": "USD",
      "timezone": "Asia/Shanghai",
      "base": { "inputMissPerMillion": 0.25, "inputHitPerMillion": 0.005, "outputPerMillion": 1 },
      "tiers": [{ "from": "09:00", "to": "12:00", "multiplier": 2 }, { "from": "14:00", "to": "18:00", "multiplier": 2 }],
      "calibration": { "billingMode": "tiered_expr", "unit": 0.5, "samples": 99 }
    }
  }
}
```

## 6. 验证与降级

| 情况 | 行为 |
|---|---|
| 快照缺失 / 模型不在快照里 | 回落 settings 静态价 |
| `settings.pricing` 被快照遮蔽（价真的不同） | 快照优先，**告警一次**并给出两边数字（配置 → 快照）与逃生口写法；**价在 1e-3 内一致时不提示** |
| 快照超过 7 天未刷新（`SNAPSHOT_STALE_DAYS`） | 告警一次并给出刷新命令；**不失效**——过期价仍比 0 成本有用，静默变 0 会让「成本显示为 0」那个原始 bug 复现 |
| `adapterConfig.pricingSource` 写错（如 `"configure"`） | 告警并回默认 `"snapshot"`，不静默接受 |
| 两处都没有 | 成本 0，**并提示一次**（给出 `pricing:sync` 与 `adapterConfig.pricing` 两条下一步）——不留一个孤零零的 0 让人猜 |
| 该模型无账单样本（学不到 `unit`） | **按 `billing_mode` 取实测默认**（`ratio` 1.0），标 `derived: true`；**绝不跨 mode 借用**（会稳定差 2 倍）|
| 分组映射不到（如 `gpt-6.1-sol` 的 `["2","16"]`） | 拒绝推导，提示「发一次该模型请求即可标定」 |
| 接口不可用 | 沿用旧快照（快照里带 `fetchedAt`，过期由 `pricing:sync` 负责刷新） |
| 节假日是否谷价 | **已评估，决定不做**（2026-11-28）：接口里根本没有日历信息（`/api/pricing` 的全部键实测过，`billing_expr` 只有 `hour()`；`/api/ratio_config` 同样无日历），**唯一**带档位信息的是账单的 `matched_tier`/`content`，而那是请求完成后才有的记录，无法用于事前显示。运行时也不能改成「每次算成本调一次接口」：`getModelCosts` 是同步热路径。代价：法定节假日落在 `09:00–12:00` / `14:00–18:00` 时显示会**高估 1 倍**，其余时间全对。若将来要改，最小路径是配置日期数组（不内置表、不识别调休）|

## 7. 实现清单（P1）

| 文件 | 作用 |
|---|---|
| `src/services/api/protocol/pricing-snapshot.ts#snapshotAdapterPricing` | 运行时读快照并转成 `AdapterPricing`；`#parseSnapshot` 逐字段校验，坏条目丢弃 |
| `src/services/api/protocol/billing-expr.ts#parseBillingExpr` | 解析 `billing_expr`：两分支系数 + 分时窗口 + 倍率（`dimension: 'hour'`），或 `len <= N` 两段的常规/超长系数（`dimension: 'len'`，2026-11-29）；不支持的形态显式报错 |
| `scripts/gateway-pricing.ts#buildModel` | 单模型取价：expr 双分支 / 经典倍率；`#learnUnits` 从账单学 `unit` |
| `src/utils/modelCost.ts#getModelCosts` | 价目顺序：快照 → `settings.pricing` → 0；快照按 **settings 的 provider 名**查（`resolveActiveProviderName()`，不用 `adapter.providerName`）|
| `src/services/api/protocol/openai-adapter.ts#getPricingSource` | **P4** 来源开关：`adapterConfig.pricingSource` → `'snapshot' \| 'config'`；registry 收窄，非法值告警回默认 |
| `src/utils/modelCost.ts#isSamePricing` | 遮蔽判定：费率（hit 缺省 = miss、write 缺省 0）/币种/档位/时区全比，相对容差 `SHADOW_TOLERANCE = 1e-3`；实测 8 例覆盖边界 |
| `bun run pricing:sync` | 抓三个只读接口 → `~/.claude/pricing-cache/<provider>.json`（`--print` 只打印）；**写盘前**自动回放自检 |
| `tests/services/api/protocol/pricing-snapshot.test.ts` | 12 例：坏模型/坏档位逐项丢弃、`[1m]` 后缀、无快照不抛 |
| `scripts/gateway-api.ts#readProviderTarget` | 三个脚本共用的只读接口工具：取 `/api/*` 根、Bearer GET、拉账单 |
| `scripts/gateway-api.ts#resolveProviderName` | 默认 provider 解析：`--provider` > `settings.activeProvider` > 第一个 provider；显式名字不存在时报错（不静默挑别的）|
| `scripts/gateway-pricing-verify.ts#verifyBills` | **P2** 账单回放（纯函数）：逐分量单价 + 端到端 quota 双向核对 |
| `bun run pricing:verify` | 只发 `GET /api/log/token`，不一致退出码 1（`--strict` 时 `unpriced` 也算失败）|
| `tests/scripts/gateway-pricing-verify.test.ts` | 21 例：真实 fixture 回放、峰谷按记录时间判、四种异常态、退出码 |
| `tests/scripts/gateway-api.test.ts` | 15 例：`/v1` 去尾、Bearer 头、账单过滤、settings 缺字段报错、默认 provider 解析（改名不失效）|
| `tests/scripts/gateway-pricing.test.ts` | 12 例：真实接口快照 + 真实账单跑完整取价链 → 0 mismatch；unit 学错模式会立刻 mismatch |

**「标定即回放」（2026-11-23）**：`pricing:sync` 写盘前拿**同一次拉到的账单**回放刚生成的快照，
多花 0 次网络请求，却能拦住「解析器算错系数」「`unit` 学错模式」这类静默错误。
不一致→退出码 1、**不落盘**（`--no-verify` 可强写，不推荐）。实测：

```
unit[tiered_expr] = 0.499996（99 条样本）
deepseek-v4.1-flash  miss $0.249998/M  hit $0.005/M  out $0.999993/M  分时 09:00-12:00×2 / 14:00-18:00×2
glm-5.3-flash        miss $0.2/M       hit $0.0575/M  out $0.7/M       经典倍率 0.4×3.5
→ 结果：ok 99　mismatch 0　unpriced 0　undecodable 1　no-time 0　→ 已写入 keketoken.json
```

**实测（2026-11-23 11:34 +08，`bun run pricing:sync`）**

```
分组：deepseek ratio=0.25　账单样本 100 条
unit[tiered_expr] = 0.500002（100 条样本）
deepseek-v4.1-flash  miss $0.250001/M  hit $0.005/M   out $1.000003/M  分时 09:00-12:00×2 / 14:00-18:00×2
glm-5.3-flash        miss $0.2/M       hit $0.0575/M  out $0.7/M       经典倍率 0.4×3.5（unit=1，无该模式样本）
→ 已写入 ~/.claude/pricing-cache/keketoken.json
```

两个模型价与 §4.10 的账单反推值一致（GLM 正是靠「按 mode 取默认」才对上：借 `tiered_expr` 的 0.5 会算成 $0.1/M）。

**实测（2026-11-23 12:07 +08，`bun run pricing:verify`）**

```
provider=keketoken　快照 2026-11-23T03:34:48.606Z　账单 100 条
容差 ±0.5%（下限 1 quota；500000 quota = $1）
结果：ok 99　mismatch 0　unpriced 0　undecodable 1　no-time 0
· #3797246 … undecodable：账单缺 price/raw_cost 字段（老记录），无法核对
全部一致：快照价格（系数 × 分组 × unit）与账单同口径，档位判断也对。
```

唯一一条 `undecodable` 是网关早期没写 `price` 字段的老记录，不是价目错。

**未做**：日历层、快照 TTL 检查（快照带 `fetchedAt`，但运行时不做新鲜度判断）。`len` 分档已于 2026-11-29 实现（P9），不再属于「未做」。

## 8. 待办

- [x] P0 探明接口能力、确定计价模型
- [x] P1 `pricing:sync` + 快照 + `getModelCosts` 接入（已提交）
- [x] P1.5 真实跑一次 `pricing:sync`，两个模型价格与账单对齐；补快照解析/降级顺序用例（`pricing-snapshot.test.ts` 12 例、`modelCost.pricing.test.ts` 增 2 例）
- [x] P2 `pricing:verify` 账单回放（实测 99 ok / 0 mismatch；真实 fixture 固化为离线用例）
- [x] P3 日历层（节假日/调休）— **已评估，决定不做**（2026-11-28 用户决定）：无证据基础，且接口侧无数据源（见 §6 同条）。判定依据：`/api/pricing` 9434 字节所有键里没有 holiday/calendar/weekend 字段，`billing_expr` 只有 `hour("Asia/Shanghai")`；账单的 `matched_tier` 只在事后存在；运行时逐次调接口会污染同步热路径。接受偏差：法定节假日峰时窗口显示高估一倍。若日后要接，路径是配置 `offpeakDates` 日期数组并抄进快照（供 `pricing:verify` 同时用作检验器），不内置日期表、不识别调休上班日
- [x] P4 `settings` 侧收敛为「兜底 + 开关」：`adapterConfig.pricingSource`（默认 `snapshot`）、遮蔽告警一次、过期提示一次（`SNAPSHOT_STALE_DAYS = 7`，不失效）
- [x] P5 推荐流程写进用户可见的地方：README「成本显示」小节 + `settings.example.json` 注释；两处都没价时提示（同一套「不让 0 成本成为谜」的策略）。**未删任何已有配置**：静态价继续作为未 sync 环境的兜底
- [x] P6 provider 改名后不写死默认名（本机 `keketoken` → `deepseek`）：重新标定快照（sync 回放 100 ok / 0 mismatch，verify 100 ok）、删掉失配的 `keketoken.json`、默认 provider 按 `settings.activeProvider` 解析。实测真实请求 `total_cost_usd` 与快照价回算逐位相同（0.00938949878）
- [x] P7 确认 `.gitignore` 的 `docs/*` **继续忽略**（2026-11-28 用户决定）：`docs/openai-provider-guide.md`、`docs/openai-provider-template.md` 的改动只保留在本机，**不 `git add -f`**，也不给这两个文件开例外；需要让它们进版本库时由用户显式要求。本文档与 `docs/2026-11-01-cache-prefix-optimization-plan.md` 是 tracked 的白名单文件，改动正常提交
- [x] P8 两个无账单 provider 写配置价目（2026-11-28）：`gpt-6.1-sol[1m]` = 0.50 / 0.025 / 2.50 / 0.625（`gpt_pro` 0.25、unit 0.49996、`len ≤ 272000` 档），`claude-sonnet-5-5[1m]` = 0.70 / 0.035 / 3.50 / 0.875（`claude` 0.35、unit 1.0）。离线验证：`openai` 侧 `getPricing` 读到、`claude` 侧读不到（anthropic 路径），详见 §2.1。未发任何模型请求、未改代码。`providers.claude` 的价目按用户决定**保持惰性**（不处理），等换中转站或改 `type` 时再说
- [x] P9 `len` 长度分档（2026-11-29，计划文档 P-A，**代码完成、验证已通过 2026-12-02**）：`AdapterPricing.lengthTiers`（`aboveTokens` + 四档单价）、`parseBillingExpr` 识别 `len <= N ? A : B`、`parseSnapshot`/`narrowPricing` 校验、`resolvePricingRates` 与分时倍率正交、`getModelCosts` 用 `promptTokensOf` 选档、`pricing:verify` 用账单 `prompt_tokens` 选档。**剩余**：`providers.<name>.models.gpt-6.1-sol[1m].pricing` 要补一条 `lengthTiers`（`aboveTokens: 272000`、miss 1 / hit 0.05 / out 3.75 / write 1.25）才真正生效——那是用户配置，不是代码
