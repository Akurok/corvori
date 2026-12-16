import type { McpServer } from '@cv/core/types/mcp'
import type { ModelProviderConfig } from '@cv/core/types/providers'
import type { ToolApprovals } from '@cv/core/types/tools'
import type { Infer } from 'convex/values'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MemoryIndex } from '../../validators/memoryModels'
import type { StreamState } from '../../validators/streams'
import type { toolkitContextValidator } from '../../validators/tools'
import type { SpawnableAgent } from '../agent/subagents'
import type { PromptItem } from '../prompt/prompts'
import type { PromptSets } from '../prompts'
import type { Session } from '../session/types'
import type { AgentWithHome } from '../skills/homes'
import type { ContextNoteFingerprints } from './contextNotes'

export type RunningStream = Omit<Doc<'streams'>, 'state'> & {
  state: Extract<StreamState, { phase: 'streaming' }>
}

export type StreamContext = {
  stream: RunningStream
  session: Session
  environment: Record<string, unknown>
  manualCompactionQueued: boolean
  toolApprovals?: ToolApprovals
  agent: AgentWithHome
  memoryReady?: boolean
  memorySearchIndex?: MemoryIndex | null
  recallQuery?: string
  hasStoredMcpOutput?: boolean
  toolkits?: Doc<'toolkits'>[]
  hasToolkitAccess?: boolean
  toolkitContext?: Infer<typeof toolkitContextValidator>[]
  toolkitSkillRevision?: string
  toolkitCount?: number
  contextNoteFingerprints?: ContextNoteFingerprints
  invoker: Doc<'users'>
  invokerSettings: Doc<'settings'> | null
  owner: Doc<'users'>
  ownerSettings: Doc<'settings'> | null
  output: Doc<'messages'> & { parts: unknown[] }
  settings: Doc<'settings'> | null
  /** Every prompt set the agent resolves to, from the `prompts` table. */
  prompts: PromptSets
  /** Enabled and disabled servers alike, joined with their credentials. */
  mcpServers: McpServer[]
  /** Providers joined with their credentials, for building the model client. */
  modelProviders: ModelProviderConfig[]
  plan: Doc<'plans'> | null
  sessionCache: Doc<'sessionCache'> | null
  /** Frozen evaluated prompt items for a complete cached prompt snapshot. */
  promptEvaluationItems?: PromptItem[]
  /** Whether this stream already owns a changeSets row. */
  hasChangeSet?: boolean
  changeSetPhase?: Doc<'changeSets'>['phase']
  changeSetMessageId?: Id<'messages'>
  spawnableAgents: SpawnableAgent[]
}
