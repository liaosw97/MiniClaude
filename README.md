<div align="center">

```
███╗   ███╗██╗███╗   ██╗██╗     ██████╗██╗      █████╗ ██╗   ██╗██████╗ ███████╗
████╗ ████║██║████╗  ██║██║    ██╔════╝██║     ██╔══██╗██║   ██║██╔══██╗██╔════╝
██╔████╔██║██║██╔██╗ ██║██║    ██║     ██║     ███████║██║   ██║██║  ██║█████╗
██║╚██╔╝██║██║██║╚██╗██║██║    ██║     ██║     ██╔══██║██║   ██║██║  ██║██╔══╝
██║ ╚═╝ ██║██║██║ ╚████║██║    ╚██████╗███████╗██║  ██║╚██████╔╝██████╔╝███████╗
╚═╝     ╚═╝╚═╝╚═╝  ╚═══╝╚═╝     ╚═════╝╚══════╝╚═╝  ╚═╝ ╚═════╝ ╚═════╝ ╚══════╝
```

### 轻量级本地 AI 编程助手

[![Bun](https://img.shields.io/badge/Bun-1.3.11+-000000?style=for-the-badge&logo=bun&logoColor=white)](https://bun.sh)
[![Node.js](https://img.shields.io/badge/Node.js-20+-339933?style=for-the-badge&logo=node.js&logoColor=white)](https://nodejs.org)
[![TypeScript](https://img.shields.io/badge/TypeScript-6.0+-3178C6?style=for-the-badge&logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![License](https://img.shields.io/badge/License-MIT-1ba784?style=for-the-badge)](LICENSE)

[官网](https://txl16095.github.io/MiniClaude/) · [使用指南](https://txl16095.github.io/MiniClaude/#/guide/quick-start) · [社区](https://github.com/txl16095/MiniClaude/discussions)

**中文** | [English](README_EN.md)

</div>

---

![MiniClaude 运行截图](assets/screenshot.png)

---

## 为什么选择 MiniClaude？

原版 **Claude Code** 删除了 **92,000 行**云服务/遥测/协作代码后得到 MiniClaude。

- **精简** — 保留 100% 核心开发功能，移除所有云服务依赖
- **安全** — 无遥测、无追踪、无同步，代码完全本地处理
- **快速** — 一个二进制文件，`bun run build && ./cli` 即可启动
- **完整** — AI 对话、代码生成、文件操作、Git、MCP、插件、技能系统

---

## 上下文管理与工具调用保护

- **自动压缩**：按当前模型的上下文窗口与输出上限计算预算；`CLAUDE_CODE_AUTO_COMPACT_WINDOW` 可限制预算采用的窗口，`CLAUDE_AUTOCOMPACT_PCT_OVERRIDE` 可调低自动压缩阈值。使用 OpenAI 兼容 Provider 时，应将 `adapterConfig.contextWindow`（或 `models.<modelId>.contextWindow`）设为服务端实际窗口，避免本地预算高估。
- **溢出恢复**：遇到可识别的上下文过长错误时，若自动压缩启用，会尝试压缩并在确认历史有缩减后重试一次；压缩失败、取消、无进展或重试失败时不会进入无限重试。
- **媒体超限恢复**：图片/PDF/多图被模型拒绝时，移除这些媒体块（替换为 `[image]` / `[document]` 标记）后重试一次，并在会话中提示移除了多少块；仍失败则带着原始错误结束本轮。该路径不依赖任何实验特性开关。
- **重复工具调用提醒**：连续相同工具名和参数的调用达到 3 次后提醒模型检查结果；第 5/8 次升级提醒。提醒不阻止工具执行，适用于所有模型与供应商。

---

## 快速开始

### 前置要求

- [Bun](https://bun.sh) >= 1.3.11 或 [Node.js](https://nodejs.org) >= 20.x
- [Git](https://git-scm.com)

### 安装构建（Bun 模式）

```bash
git clone https://github.com/txl16095/MiniClaude.git && cd MiniClaude
bun install
bun run build
```

### 使用 Node.js（可选）

MiniClaude 同时支持 Bun 和 Node.js 运行环境。

**通过 npm 安装（推荐）：**

```bash
# 全局安装
npm install -g miniclaude

# 本地安装
npm install miniclaude
```

**离线安装：**

1. 从 Releases 下载离线包 `miniclaude-{version}.tgz`
2. 运行安装命令：

```bash
# 本地安装
npm install ./miniclaude-{version}.tgz

# 全局安装
npm install -g ./miniclaude-{version}.tgz
```

**从源码构建（Node.js 模式）：**

```bash
git clone https://github.com/txl16095/MiniClaude.git && cd MiniClaude
bun install
bun run build:node
node dist/miniclaude-node.js --version
```

### 配置文件

MiniClaude 完全兼容 Claude Code 的配置体系，主推在 `~/.claude/settings.json` 中集中管理。

| 配置方式                  | 路径                      | 适用场景                     |
| ------------------------- | ------------------------- | ---------------------------- |
| **settings.json（推荐）** | `~/.claude/settings.json` | 全局配置，多 Provider 热切换 |
| **.env**                  | 项目根目录 `.env`         | 开发调试，临时覆盖           |

**推荐：settings.json**

复制模板并编辑（两种模板任选）：

```bash
# 无 Provider 最简版（单模型，复制即用）
cp settings.minimal.example.json ~/.claude/settings.json

# 多 Provider 热切换完整版（含 MCP、插件、权限等）
cp settings.example.json ~/.claude/settings.json

# Linux/macOS: ~/.claude/settings.json
# Windows:     C:\Users\<用户名>\.claude\settings.json
```

无 Provider 最简配置（DeepSeek V4 为例）：

```json
{
    "env": {
        "ANTHROPIC_BASE_URL": "https://api.deepseek.com/anthropic",
        "ANTHROPIC_AUTH_TOKEN": "sk-your-api-key-here",
        "ANTHROPIC_MODEL": "deepseek-v4-pro[1m]"
    },
    "model": "deepseek-v4-pro[1m]"
}
```

> DeepSeek V4 走官方 Anthropic 兼容端点（`/anthropic`），模型名：`deepseek-v4-pro[1m]`（Pro + 1M 上下文，长对话/大仓库）与 `deepseek-v4-flash`（轻量快速，适合子任务）。
>
> ⚠️ 多 Provider 热切换注意：顶层 `env` 优先（唯一真相源），`providers.<name>.env` 只**补缺不覆盖**——想让某个变量随 `/provider` 切换（如模型列表档位、思考等级），需写在 `providers.<name>.env` 里且顶层 `env` 不写同名 key（详见 [settings.example.json](settings.example.json)）。

**备选：.env（开发模式）**

```bash
# 复制 .env.example 并填入密钥
cp .env.example .env
bun run dev
# 或 Windows: start.bat
```

Windows 用户也可双击 `start.bat` 直接启动开发模式。

---

## 断点调试（VSCode / VSCodium）

项目已内置完整的调试配置（`.vscode/launch.json`），可直接在编辑器中打断点调试。

### 准备工作（只需一次）

1. **安装 Bun 调试扩展**（推荐方式）
    - 打开扩展面板搜索 **Bun**（`oven.bun-vscode`）并安装
    - 或在命令面板（`Ctrl+Shift+P`）执行 **Extensions: Install Recommended Extensions** 一键安装所有推荐扩展
2. 确认环境已安装 [Bun](https://bun.sh) >= 1.3.11（`bun --version`）

### 终端启动即调试：`bun run dev:debug`

不想用 F5 启动调试器的话，可直接在终端运行 `bun run dev:debug`，程序会以 `--inspect-brk` 模式启动并**停在第一行代码等调试器连接**：

1. 先在源码中设置**断点**
2. 终端运行 `bun run dev:debug`，看到 `Bun Inspector` 监听输出即表示已进入调试模式
3. 按 `Ctrl+Shift+D` 打开运行和调试面板，选择 **Bun: 附加到 dev:debug 进程**
4. 按 `F5` 附加，即可断点调试、单步执行、查看变量

> `dev` 仍保持纯净直接运行；`dev:debug` 唯一差异是加上了 `--inspect-brk=ws://localhost:6499/` 参数，如需传 CLI 参数（如 `bun run dev:debug -- --print "你好"`）在后面追加即可。端口可在 `package.json` 的 `dev:debug` 脚本中修改。

### 推荐方式：Bun 直接调试 TS 源码

1. 在 `src/` 任意 `.ts` / `.tsx` 文件中点击行号左侧设置**断点**
2. 打开 **运行和调试** 面板（`Ctrl+Shift+D`）
3. 顶部下拉框选择 **Bun: 调试 MiniClaude (dev)**
4. 按 `F5` 启动调试

该方式直接运行 `src/entrypoints/cli.tsx`，断点命中源码行，支持变量监视、调用栈、单步执行。若需传入 CLI 参数（如 `--model`），在 `launch.json` 的 `args` 数组中配置。修改代码后 `watch: true` 会自动重启。

### 备选方式一：Node.js 调试（带 sourcemap）

适用于希望使用 Node.js 调试器（如 IntelliJ 调试模型、`--inspect` 协议）的场景：

1. 选择 **Node: 调试构建后 JS** 配置
2. 按 `F5`，会自动先执行 `bun run build:node:dev` 生成带 sourcemap 的 `dist/miniclaude-node.js`，再将断点映射回 TS 源码

> ⚠ 注意：此方式依赖 preLaunchTask 构建，首次启动稍慢；修改源码后需重启调试以重新构建。

### 备选方式二：附加到运行中进程

1. 先在终端手动运行：`bun run dev`
2. 选择 **Node: 附加到运行中进程** 配置
3. 按 `F5`，在进程列表中选中对应进程即可附加调试

### 调试单测

在 `tests/` 下打开某个测试文件，选择 **Bun: 调试测试文件** 配置并按 `F5`，即可断点调试单个测试文件；也可在终端执行 `bun test` 运行全部测试。

### 常见问题

- **找不到 `bun` 命令**：确认 Bun 已安装并加入 PATH，重启 VSCode/VSCodium
- **断点不命中**：确认选择的是 "Bun" 类型配置（而非 Node），且 `launch.json` 的 `program` 指向 `src/entrypoints/cli.tsx`
- **提示未安装扩展**：安装 `oven.bun-vscode` 扩展后重启编辑器

### 多 Provider 热切换

```bash
/provider              # 查看可用 Provider
/provider deepseek     # 切到 DeepSeek（全局，所有窗口生效）
/provider kiro --session  # 仅当前窗口切换，不影响其他 session
```

Provider 配置也写在 `settings.json` 的 `providers` 块中，切换无需重启。

### 成本显示（OpenAI 兼容 Provider）

成本单价优先**取网关接口**，不要在配置里手写死：

```bash
bun run pricing:sync     # 只读接口 + 账单标定 → ~/.claude/pricing-cache/<provider>.json
bun run pricing:verify   # 用最近 100 条真实账单回放核对（只读、零成本，不一致退出码 1）
```

- 有快照时，`adapterConfig.pricing` 只是**兜底**；只有两边价**真的不同**（>0.1%，即超出账单标定噪声）时才提示一次。要强制用静态价：`"pricingSource": "config"`。
- 快照超过 7 天未刷新会提示（**不失效**：宁可显示旧价，也不静默变成 0）。
- 两处都没有价 → 成本显示 0 **并提示**，不会只留一个 0 让你猜。
- 网关按 **prompt 长度**分档时（`billing_expr` 的 `len` 分支，如 `gpt-6.1-sol` 的 272k 两段），用 `pricing.lengthTiers` 表达超长档：`base` 是 `len <= aboveTokens` 的常规价，`promptTokens > aboveTokens` 时改用该档的四档单价。不配档位（或长度未知）= 全部按 base 计，与旧行为一致。
- Anthropic 协议 Provider 走内置价目表，不需要配 `pricing`。

---

## 核心功能

| 类别     | 功能                                                         |
| -------- | ------------------------------------------------------------ |
| AI 能力  | 智能对话 · 代码生成 · 项目理解 · 多模型 · 多 Provider 热切换 |
| 文件工具 | Read / Write / Edit / Glob / Grep / HTML 报告                |
| 开发集成 | Shell (Bash/PowerShell) · Git · LSP                          |
| 扩展生态 | MCP 协议 · 插件系统 · 技能系统 · Chrome 扩展                 |
| 安全     | **hard_deny** 无条件禁止规则 · 权限控制 · Hooks              |
| 观测诊断 | Trace 录制（`trace repair` 修复损坏行）· cache-obs ↔ wire 对齐 · Provider 价格表成本估算 |

---

## 与 Claude Code 的差异

|              | Claude Code | MiniClaude                 |
| ------------ | ----------- | -------------------------- |
| 核心开发功能 | ✓           | ✓                          |
| 云服务集成   | ✓           | **已移除**                 |
| 遥测上报     | ✓           | **已移除**                 |
| 团队协作     | ✓           | **已移除**                 |
| 代码量       | ~100%       | **~20%**（删除 92,000 行） |

<details>
<summary>已移除模块详情（点击展开）</summary>

- **云服务** (7K 行) — OAuth、遥测、设置同步、策略限制
- **协作** (24K 行) — 团队协作、桥接模式、远程控制
- **速率限制** (48K 行) — 限速系统、用量分析、文件云存储
- **实验/集成** (5K 行) — 语音、桌面、Teleport、自动更新
- **命令精简** — 移除 42 个授权/实验/内部命令

</details>

---

## 文档

完整使用指南请访问 [官网文档](https://txl16095.github.io/MiniClaude/#/guide/quick-start)：

| 分类     | 内容                                                             |
| -------- | ---------------------------------------------------------------- |
| 快速开始 | 安装启动、环境变量、第三方模型、全局使用、FAQ                    |
| 功能指南 | 命令大全、工具详解、hard_deny 安全规则、HTML 输出、技能系统、MCP |
| 参考     | 项目结构、与原版差异                                             |

---

## 贡献

```bash
git checkout -b feat/amazing-feature
git commit -m 'feat: add amazing feature'
git push origin feat/amazing-feature
# 提交 PR 到 dev 分支
```

---

## 许可证

**MIT License** © 2026 [txl16095](https://github.com/txl16095)

基于 [free-code](https://github.com/paoloanzn/free-code) 改造 · 原始代码版权归 [Anthropic PBC](https://www.anthropic.com) 所有

> ⚠ 本项目不是 Anthropic 官方项目，仅供学习研究使用。

---

<div align="center">

[![Website](https://img.shields.io/badge/官网-1ba784?style=for-the-badge)](https://txl16095.github.io/MiniClaude/)
[![Claude Code](https://img.shields.io/badge/Claude_Code-orange?style=for-the-badge)](https://docs.anthropic.com/en/docs/claude-code)
[![Bun](https://img.shields.io/badge/Bun-000000?style=for-the-badge&logo=bun&logoColor=white)](https://bun.sh)

**如果这个项目对你有帮助，请给个 Star ⭐**

</div>
