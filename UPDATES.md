# MiniClaude 更新方案

> 基于 2026-08-01 提交 `6176e9f`（fix: 多供应商接入后会话界面无法显示）之后的遗留问题梳理。
> 当前分支：`feat/openai-compat-api`

---

## 状态

已提交（commit `6176e9f`，5 个文件）：

- `src/entrypoints/init.ts`：init() 中在 enableConfigs/applySafeConfigEnvironmentVariables 之后动态 `initAdapters()`，修正多供应商配置读取时机
- `src/services/api/protocol/registry.ts`：`getCurrentAdapter` 惰性初始化兜底，启动路径提前触达不再抛 AdapterNotInitializedError 崩溃
- `src/utils/swarm/teamHelpers.ts`：补 `cleanupSessionTeams` 导出（init.ts 引用所需）
- `tests/services/api/protocol/registry.test.ts`：新增启动路径惰性初始化回归测试
- `tsconfig.json`：`ignoreDeprecations: "6.0"` 解除 baseUrl 弃用报错

验证：registry 测试 5/5 通过；`bun run ./cli --version` 正常；本次改动文件无 TS 错误。

---

## 遗留问题清单（按优先级排序）

### P0 — 热切换不生效（多供应商核心缺陷，建议下一步立即做）

**问题定位**：`getInitializedAdapter()`（registry.ts L30-60）能根据 `settings.activeProvider` 路由到正确的 **adapter 类型**，但所选 provider 的 `env`（`ANTHROPIC_BASE_URL`、`ANTHROPIC_AUTH_TOKEN` 等）**从未合并进 `process.env`**。SDK 发起 HTTP 请求时读取的是全局 process.env——所以会话界面能显示，但请求仍发往默认终点，切换供应商实际无效。

**方案**（涉及 `registry.ts` + `utils/settings/settings.ts`）：

1. 抽取 `resolveActiveProviderEnv()` 工具：读取 `settings.activeProvider`，将对应 provider 的 `env` 合并进 `process.env`（仅当 process.env 未显式设置时覆盖——init 早期顶层 env 已入 process.env，providers env 仅补缺不覆盖，与"顶层 env 优先"一致）
2. **仅在 init() 启动调用点执行一次**（不进 `initAdapters()` 函数体——该函数在 `/provider` 热切换后也会被调用，见核验记录 P0）；`/provider` 热切换路径不调用它
3. settings 不可用时保持现状，不做任何覆盖（失败安全）
4. 新增测试：直接测 `resolveActiveProviderEnv`（mock settings + 快照/恢复 process.env），断言仅补缺、不覆盖已设 key

**风险**：env 覆盖优先级策略需在 README 文档化；远端/受管环境如有 provider env 需加 gating。另注意：`/provider` 全局切换（provider.tsx:33-59）仅写顶层 env，**不更新 `settings.activeProvider`**——ProviderList 的 active 标记按 baseUrl 匹配（provider.tsx:126-128），两者可能不一致。可考虑让 `/provider` 全局切换同时写 activeProvider，但非 P0 必需。

### P1 — 路由失败可观测性（低风险，顺手改）

**问题**：fallback 到 anthropic 是静默的，用户配置 openai-compatible 失败时无任何提示。

**方案**：`getInitializedAdapter` catch 分支加 `logForDebugging` 警告，输出 resolvedType 与 fallback 原因。

### P2 — 死代码清理（低风险）

**方案**：`AdapterNotInitializedError` 已无引用（registry.ts 移除 import 后），删除 `errors.ts` 中的定义；全局搜索确认无其他引用后清理。

### P3 — 配置热重载（增强，非必须）

**现状**：initAdapters 仅启动时执行一次；运行中修改 settings 的 activeProvider 不生效。

**方案**：在 settings 变更订阅处理中调用 `initAdapters()`（幂等），实现运行中切换供应商无需重启。

### P4 — 预存 TS 错误（不在本任务范围，建议单独处理）

`@opentelemetry/*` 依赖缺失（bootstrap/state.ts）、`cli/handlers/auth.ts` 与 OAuth 类型不匹配等为项目**既有**错误，与本次改动无关。

---

## 建议实施顺序

P0 → P1 → P2 → P3。其中 P0 是"接入多供应商后切换真正可用"的关键，建议优先。

---

## 方案核验记录（2026-08-01）

对上述清单逐项代码核验后的结论与修正。核验方式：源码比对 + grep 全仓验证。

### P0 — 论断部分成立，需修正；方案可行

**已验证的事实链：**

- ✅ `providers[activeProvider].env` **确实从未进入 process.env**：
    - `getInitializedAdapter()`（registry.ts L33-45）只读 `type` 做路由，不合并 env
    - `applyConfigEnvironmentVariables()`（managedEnv.ts:187）只合并 **settings.json 顶层** `env` 字段
    - SDK 的 baseURL / apiKey 从 `process.env.ANTHROPIC_BASE_URL` / `getAnthropicApiKey()` 读取（client.ts:138）
- ⚠️ **"切换供应商实际无效"过于绝对**——`/provider` 命令两条路径都已生效（实际文件：`src/commands/provider/provider.tsx`）：
    - 非 `--session`：写 settings.json **顶层 env** + `applyConfigEnvironmentVariables()` 热加载（provider.tsx:33-59）
    - `--session`：`Object.assign(process.env, provider.env)`（provider.tsx:31）
    - ⚠️ 两条路径**随后都会调用 `initAdapters()` 重建 adapter 注册**（provider.tsx:63）——P0 方案若在 `initAdapters()` 内合并 `providers[activeProvider].env`，会与这两条热切换路径双向冲突（见下方方案修正）

**P0 真正失效的场景（应聚焦于此）：**

1. 在 settings.json **手动配置** `providers` + `activeProvider` 后启动——adapter 类型路由正确，但 env 不合并，请求发往旧/默认终点
2. 顶层 `env` 与 `activeProvider` 不一致时 → 建议 README 文档化"**以顶层 env 为准**"（`/provider` 全局切换即写顶层 env，将其定为唯一真相源最简洁，无需特殊兼容逻辑）

**方案修正：**

| 原方案步骤                              | 核验结论                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 抽取 `resolveActiveProviderEnv()`       | ✅ 可行                                                                                                                                                                                                                                                                                                                                               |
| `initAdapters()` 内调用一次（启动生效） | ⚠️ **须修正**：`initAdapters()` 并非只启动时调用——`/provider` 切换后也会调用（provider.tsx:63）。若在 `initAdapters()` 函数体内合并 `providers[activeProvider].env`，会与热切换路径双向冲突。**改为仅在 init() 的启动调用点**执行一次 `resolveActiveProviderEnv()`，`/provider` 热切换路径不调用它（其已通过写顶层 env + 显式 `initAdapters()` 生效） |
| `getInitializedAdapter()` 路由处调用    | ⚠️ **不建议**：热点路径（每次 `getCurrentAdapter()` 触发，modelOptions 逐项调用），重复解析+合并有开销；热切换场景 `/provider` 已处理，P3 接管运行中切换                                                                                                                                                                                              |
| 显式环境变量优先                        | ⚠️ **表述调整**：默认场景下 `applyConfigEnvironmentVariables()`（main.tsx:1957 信任后执行）用 `Object.assign` **无条件覆盖** shell 显式 set 的 provider 变量 → 实际优先链是**顶层 env > 显式 process.env**，与原表述相反（见第二轮验证）；README 文档化时以"顶层 env 为唯一真相源"为准                                                                |
| 新增测试                                | ✅ 可写：直接测 `resolveActiveProviderEnv`（mock settings + 快照/恢复 process.env），断言仅补缺不覆盖已设 key                                                                                                                                                                                                                                         |

### P1 — 路由失败可观测性：✅ 可行，低风险

catch 分支加 `logForDebugging` 即可。注意 registry.ts 当前未 import 该函数，需补充。

### P2 — 死代码清理：表述不准确

`AdapterNotInitializedError` **仍有引用**，非"已无引用"：

- `src/services/api/protocol/errors.ts:27` 类定义
- `tests/services/api/protocol/errors.test.ts:32-40` 测试（describe + 2 个用例）

清理范围须**同步包含 errors.test.ts** 中的相关测试。

### P3 — 配置热重载：成本被低估

当前**无 settings 变更订阅机制**（grep 无 watcher/subscribe）。原方案前提"在 settings 变更订阅处理中调用"——订阅本身不存在，需先建（fs.watch settings.json，或 `/provider` 切换点主动触发 `initAdapters()`，利用其幂等性）。属新机制建设，非"顺手改"。

### P4 — 预存 TS 错误：✅ 确认与本次改动无关

### 修正后实施顺序

**P0（修正版）→ P1 → P2（含测试清理）→ P3（先建订阅机制）**

P0 修正要点：

1. 只做 `resolveActiveProviderEnv()`，**仅在 init() 启动调用点执行一次**（不进 `initAdapters()` 函数体，避免与 provider.tsx:63 的热切换重建冲突）
2. `getInitializedAdapter()` 热点路径不调用（性能 + 热切换已由 `/provider` 处理）
3. env 优先级：`providers[activeProvider].env` ⊂ 顶层 env（顶层 env 为唯一真相源、优先；`/provider` 全局切换写的就是顶层 env）
4. 优先级：**顶层 env > 显式 process.env > providers[activeProvider].env**（默认场景，README 文档化；SSH 隧道场景例外见第二轮验证）

### 第二轮验证（2026-08-01，修正版方案可行性核验）

**结论：修正版方案整体可行，落地点已确认；P0 修正要点第 4 条的优先级表述已按下方证据修正（默认场景下与实际行为相反）。**

| 修正点                            | 核验结论                                                                                                                                                                                        |
| --------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| 仅 init() 启动调用点执行一次      | ✅ 正确：provider.tsx:63 热切换后确实会调 `initAdapters()`，函数体内合并 env 会与热切换路径双向冲突；移到 init() 调用点干净规避                                                                 |
| 与 `/provider` 热切换无冲突       | ✅ `/provider` 两条路径（写顶层 env / `Object.assign`）都不经 `resolveActiveProviderEnv`，不会混入旧 providers env                                                                              |
| activeProvider 不一致问题         | ✅ 属实：`/provider` 全局切换只写顶层 env（provider.tsx:34），不更新 `settings.activeProvider`；ProviderList 按 baseURL 匹配（provider.tsx:126-128）                                            |
| 失败安全（settings 不可用不覆盖） | ✅ 合理，try/catch 包裹即可                                                                                                                                                                     |
| 测试写法                          | ⚠️ 调整：`resolveActiveProviderEnv` 已不在 `initAdapters()` 内，测试应直接测该函数（mock `getInitialSettings` + 快照/恢复 process.env），而非"initAdapters 后断言"                              |
| 落点                              | ✅ init.ts 已动态 import registry.js（与 `initAdapters` 同处），`resolveActiveProviderEnv` 放 registry.ts 导出即可，无需新文件；init() 时 settings 已加载（enableConfigs 在 init.ts:50 先执行） |

**⚠️ 优先级表述验证（P0 修正要点第 4 条）：**

原表述"显式 process.env > 顶层 env"**经 managedEnv.ts 源码核验须修正（默认场景相反）：**

- `applyConfigEnvironmentVariables()`（managedEnv.ts:187-198）对 settings 合并的每份 env 过 `filterSettingsEnv()` = `withoutCcdSpawnEnvKeys(withoutHostManagedProviderVars(withoutSSHTunnelVars(env)))`
- `withoutSSHTunnelVars`（L23-36）**仅当 `process.env.ANTHROPIC_UNIX_SOCKET` 已设置时**才剔除 `ANTHROPIC_BASE_URL`/`ANTHROPIC_API_KEY`/`ANTHROPIC_AUTH_TOKEN`——默认本地场景无该变量，filter 不剔除任何 provider 变量
- 因此默认场景下 `Object.assign(process.env, settings.env)` **无条件覆盖** shell 显式 set 的 provider 变量 → **实际优先级：顶层 env > 显式 process.env > providers[activeProvider].env**
- 与 P0 修正要点第 4 条"显式 process.env > 顶层 env"**相反**，须改为"顶层 env 为唯一真相源"
- 时序：init() `enableConfigs` → `applySafeConfigEnvironmentVariables`（顶层 env 入 process.env，managedEnv.ts:136-149 实测确认）→ `resolveActiveProviderEnv`（"未设置才覆盖"→ 顶层 env 已设的 key 被跳过，providers env 只补缺）→ 信任后 `applyConfigEnvironmentVariables`（顶层 env 最终覆盖一切）——顶层 env 最终胜出，与"以顶层 env 为准"建议天然一致
- SSH 隧道场景（`ANTHROPIC_UNIX_SOCKET` 已设）：上述剔除生效，显式 process.env 保留——该场景不影响 P0 修复

### 第三轮验证（2026-08-01，P0 最终版可行性核验）

**结论：方案可行，与代码行为一致；补充一个必须落地的 gating 细节（现成机制，非新建设）。**

| 论断 | 核验结果 |
| --- | --- |
| `withoutSSHTunnelVars`（managedEnv.ts:23-36）仅当 `ANTHROPIC_UNIX_SOCKET` 已设才剔除 provider 变量 | ✅ 属实（L26 `if (!env \|\| !process.env.ANTHROPIC_UNIX_SOCKET) return env \|\| {}`） |
| init 早期顶层 env 已入 process.env | ✅ 属实：`applySafeConfigEnvironmentVariables()`（managedEnv.ts:136-149）在 init() 内即合并 userSettings/flagSettings 顶层 env |
| 时序链（safe env → resolveActiveProviderEnv 仅补缺 → 信任后完整 env 覆盖） | ✅ 成立，providers env 补缺时跳过已设 key |
| 优先级：顶层 env > 显式 process.env > providers env（默认场景） | ✅ 成立 |
| 测试写法（直接测 resolveActiveProviderEnv + 快照/恢复 env） | ✅ 可行，覆盖三态：补缺 / 不覆盖已设 / settings 不可用无操作 |

**⚠️ 必须补充：复用现有 host 管理 gating（防绕过）**

P0 风险项提到"远端/受管环境如有 provider env 需加 gating"，但未指明机制。现成机制已存在：

- `withoutHostManagedProviderVars`（managedEnv.ts:45-59）：当 `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` 设置时，settings env 中的 provider 变量被剔除（host 拥有路由）
- **`resolveActiveProviderEnv` 必须复用此 gate**：否则受管环境中 providers 子配置的 env 会把 `ANTHROPIC_BASE_URL` 直接注入 process.env，**绕过 host 管理路由**——settings env 有 gating，providers env 没有，形成旁路
- 实现：合并前检查 `CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST`，设置时跳过合并（或复用 `isProviderManagedEnvVar` 逐 key 过滤）

**P0 最终落地清单（叠加此前各轮修正）：**

1. `resolveActiveProviderEnv()` 放 registry.ts 导出：读 `settings.activeProvider` → providers 对应 `env`，仅补缺不覆盖（已设 key 跳过）
2. 受管 gating：`CLAUDE_CODE_PROVIDER_MANAGED_BY_HOST` 设置时跳过合并（复用现有 gate）
3. 仅 init() 启动调用点执行一次（init.ts 动态 import registry.js 处，与 `initAdapters()` 同批）；`/provider` 热切换路径不调用
4. settings 不可用 → 无操作（try/catch 失败安全）
5. 测试：直接测该函数（mock settings + 快照/恢复 process.env），断言补缺/不覆盖/无操作三态 + 受管 gating 生效
