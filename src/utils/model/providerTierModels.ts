// MiniClaude/src/utils/model/providerTierModels.ts
//
// provider 档位模型（`providers.<name>.defaultModels`）的进程内激活态。
//
// 语义（见 docs/openai-provider-guide.md「模型档位映射」）：
// `defaultModels.{opus,sonnet,haiku}` 与 `ANTHROPIC_DEFAULT_{OPUS,SONNET,HAIKU}_MODEL`
// 一一对应（配置时两者取值应相同）；同时存在时 **defaultModels 覆盖对应 env**。
//
// 为什么用模块级状态而不是每次读 settings：
// 1. `/provider -s`（会话级切换）只改进程内状态，不写 `settings.activeProvider`，
//    只读 settings 会拿到上一家 provider 的档位映射；
// 2. `getDefault{Sonnet,Haiku,Opus}Model()` 在模型解析热路径上（每请求多次），
//    避免重复读盘。
//
// 启动时尚未激活过 provider（本模块为空）→ 由 model.ts 回落到
// `settings.activeProvider` 对应条目的 defaultModels。

export interface ProviderTierModels {
  sonnet?: string
  haiku?: string
  opus?: string
}

let activeTierModels: ProviderTierModels | undefined

/** 激活 provider 时写入（global 与 session 两条路径都要写） */
export function setActiveProviderTierModels(
  models: ProviderTierModels | undefined,
): void {
  activeTierModels = models
}

export function getActiveProviderTierModels(): ProviderTierModels | undefined {
  return activeTierModels
}

/** 仅供测试：重置模块级状态 */
export function resetActiveProviderTierModelsForTestingOnly(): void {
  activeTierModels = undefined
}
