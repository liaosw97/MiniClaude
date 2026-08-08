import type { AgentMemoryScope } from '../../../tools/AgentTool/agentMemory.js'
import type { SettingSource } from '../../../utils/settings/constants.js'

/**
 * Wizard data accumulated across the new-agent-creation steps.
 * Loose index signature keeps step payloads (finalAgent variants, generated
 * agent blobs) assignable without rigid structural checks.
 */
export type AgentWizardData = {
  location?: SettingSource
  agentType?: string
  whenToUse?: string
  systemPrompt?: string
  selectedModel?: string
  selectedTools?: string[]
  selectedColor?: string
  selectedMemory?: AgentMemoryScope
  method?: string
  generationPrompt?: string
  generatedAgent?: unknown
  wasGenerated?: boolean
  finalAgent?: {
    agentType?: string
    whenToUse?: string
    tools?: string[]
    color?: string
    model?: string
    memory?: AgentMemoryScope
    getSystemPrompt?: () => string
    [key: string]: unknown
  }
  [key: string]: unknown
}
