# 代码审查报告复核（基于实测验证）

> 日期：2026-08（复核）· 复核人：pi（带终端实测权限）
> 复核对象：工作区静态审查报告（无终端权限版）
> 方法：最小实验验证 `bun:bundle` 语义 + 全量 `tsc` / `bun run build` 实测

## TL;DR

原报告的 P0（运行时炸弹）定性**不成立**——源于把 `feature()` 当作普通运行时函数，实为 **Bun 编译期宏**。当前仓库真实状态：`bun run build` 干净通过（exit=0），tsc 仅 **91 个错误**（全部 TS2367 字面量比较告警，非运行期问题），而非报告引用的 1953（UPDATES.md 历史记录，本分支已修复 ~1860 个）。

## 一、关键机制验证：`feature()` 是 Bun 编译期宏

源码 `import { feature } from 'bun:bundle'`（176 个文件）。Bun 1.3.14 原生支持，实测：

- 仅允许出现在 if / ternary 条件位（其余位置编译报错）
- feature **关闭**时：`if (feature('X')) {...}` 折叠为 `if (false) {}`，整块删除；
  指向不存在模块的 `null as unknown as typeof import('./ghost.js')` 因 **type-only import 不触发模块解析**，不打包、不报错
- feature **开启**时：条件为 true，`null` 占位被替换为真实模块内容
  （真实仓库中被引用模块均存在：`memoryShapeTelemetry.ts`、`snipProjection.ts`、`snipCompact.ts`、`SnipBoundaryMessage.tsx`、`assistant/index.ts`、`coordinatorMode.ts`）
- `bun run` 直接执行（dev，不经 build）时未开 feature → 恒 false

**推论**：`feature('X') ? null as unknown as typeof import('./y.js') : null` 是上游 Claude Code 剔除 Ant 私有模块后的标准残留形态。`null` 字面量是**类型占位**，不是运行时值。所有调用点（`findRelevantMemories.ts:66`、`Message.tsx:249`）均位于 `if (feature(...))` 守卫内，未开 feature 时整块裁剪，**无 null 解构崩溃**。

## 二、逐条判定

| # | 原报告 | 实测 | 判定 |
|---|---|---|---|
| 1 | main.tsx/Messages.tsx/prompts.ts 的 `? null : null` 是死代码 | 编译期条件导入惯用法，未开 feature 时正确裁剪 | ❌ 误解 |
| 2 | findRelevantMemories.ts:66、Message.tsx:249 开 feature 即 TypeError | feature 开启时 `null` 被替换为真实模块（模块存在），不开则整块删除 | ❌ 误解 |
| 3 | 1953 个 tsc 错误（TS2339/2322/2307/2305） | **实测 91 个，全部 TS2367**；TS2307/2305 等已在本分支修复 | ❌ 数据过时 |
| 4 | 14 处 ghost import 被 @ts-expect-error 掩盖 | 是上游 Ant 私有残留（main.tsx 23 处注释 "ant-only ghost module"）；type-only + 常量折叠 → 无害；`assistant/gate.ts` 确缺失但调用点全在 feature 守卫内 | ⚠️ 成立但无害 |
| 5 | 74 处 `"external"==='ant'` 死代码 + REPL.tsx require 指向已删组件 | 实测 87 处；恒 false 常量分支，Bun define 折叠删除；已删组件（AntModelSwitchCallout/UndercoverAutoCallout）确认不存在但构建通过；91 个 TS2367 由此产生 | ⚠️ 成立但无害（源码整洁度问题） |
| 6 | tsconfig `strict:false` | 确认存在，掩盖类型漏洞 | ✅ 成立 |
| 7 | tsconfig include 不存在的 `vendor/**/*` | 确认存在（vendor 仅剩 2 个 napi 目录） | ✅ 成立（低风险） |
| 8 | 测试 setup mock 使 feature 恒 false，掩盖问题 | 前提（存在运行时问题）不成立 | ⚠️ 部分成立 |
| 9 | `bash.exe.stackdump` 残留 | **实测存在**（1221 B，2026-08-09），被 gitignore | ✅ 成立 |
| 10 | `test/` 仅剩 traces/，与 vitest include `tests/**` 混淆 | 确认（命名混淆，无功能影响） | ⚠️ 无害 |
| 11 | `typescript: ^6.0.2` 疑笔误 | **实测 node_modules 已装 typescript@6.0.2**（Bun 生态已跟进 TS6），非笔误 | ❌ 误判 |

## 三、健康项确认

- 测试引用一致性、ultrareviewQuota stub、无 debugger 残留：✅ 复核通过
- `bun run build` 全量成功（exit=0，含 viewer 复制）
- UPDATES.md 的修复记录真实有效：第五/六轮修复后 tsc 从 1984 → 1953 →（本分支继续收敛至 91）

## 四、真实可执行的改进项（按价值排序）

| 优先级 | 事项 | 价值 |
|---|---|---|
| P1 | 消除 91 个 TS2367：提取 `const IS_ANT = "external" === 'ant'` 统一常量，或改用 `feature('ANT')` | tsc 归零，构建告警消失；改动面 ~10 文件 |
| P2 | 删除 `bash.exe.stackdump` | 清理残留 |
| P3 | 分期开启 `strictNullChecks`（`strict:false` 现状） | 长期类型安全（工作量大，需分目录推进） |
| P4 | tsconfig 移除 `vendor/**/*`、确认 test/ 目录去留 | 配置与事实对齐 |

> 不建议：改写 16 处 `null as unknown as` 为动态 `await import()`——会破坏 Bun 的编译期裁剪能力且引入真实异步竞态；这些是上游同源形态，本地改动反而脱离上游。
> 不建议：删除 `"external"==='ant'` 死代码——保留 Ant 分支便于上游代码同步/未来切换，仅需消除 TS2367 噪音。
