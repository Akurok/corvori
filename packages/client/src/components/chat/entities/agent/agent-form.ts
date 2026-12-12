import type {
  CreateAgentArgs,
  MathMode,
  OrderedItem,
  Prompt,
  PromptItem,
  PromptMarkerType,
  ReminderPrompt,
  ScrollMode,
  UpdateAgentArgs,
} from '@/lib/chat'
import { snapshotTheme } from '@/lib/theme-worker'
import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import { createDefaultAgent } from '@cv/convex/model/defaults'
import { ensurePromptMarkers } from '@cv/convex/model/prompt/markers'
import type { ItemCategoryEdit } from '@cv/convex/validators/userCategories'
import { normalizeSubagentOverrides } from '@cv/core/subagent-settings'
import { normalizeToolSelection } from '@cv/core/tool-capabilities'
import type {
  AgentModelOverride,
  AgentSubAgentsMode,
  AgentSubagentOverride,
} from '@cv/core/types'

import type { MemoryDraft } from './memory-draft'

/** The agent's prompt rows, grouped by scope. */
export type AgentPromptSets = {
  prompts: PromptItem[]
  reminderPrompts: ReminderPrompt[]
  // `null` means "inherit the user's set"
  compactionPrompts: Prompt[] | null
  impersonationPrompts: Prompt[] | null
}

export const EMPTY_AGENT_PROMPT_SETS: AgentPromptSets = {
  prompts: [],
  reminderPrompts: [],
  compactionPrompts: null,
  impersonationPrompts: null,
}

/** Structural markers every agent prompt list carries. */
export const AGENT_PROMPT_MARKERS: PromptMarkerType[] = [
  'message-history',
  'system-boundary',
]

// All tools are off by default
export type AgentToolSelection = string[]

/** The half of the form stored as fields on the agent document. */
export type AgentDocValues = {
  name: string
  description: string
  promptOrder: OrderedItem[] | null
  libraryReminderIds: string[]
  tools: AgentToolSelection
  shell: string
  autoApproveTools: string[]
  autoApproveShell: string[]
  autoApprovePaths: string[]
  subAgentsMode: AgentSubAgentsMode
  subAgentIds: Id<'agents'>[]
  subAgentOverrides: AgentSubagentOverride<Id<'agents'>>[]
  // Context
  modelOverride: AgentModelOverride | null
  memoriesEnabled: boolean | null
  shareUserDisplayNames: boolean
  shareAgentDisplayNames: boolean
  maskOtherAgents: boolean
  customCss: string
  scrollMode: ScrollMode | null
  themeColor: string
  mathMode: MathMode | null
  chatWidth: number | null
  codeBlockHighlighting: boolean | null
  codeBlockLineNumbers: boolean | null
}

/** The full agent settings form shape. */
export type AgentFormValues = AgentDocValues & AgentPromptSets & {
  categoryEdit: ItemCategoryEdit | null
  memoryChanges: MemoryDraft
}

/** The form's shape for an agent that does not exist yet. */
export const EMPTY_AGENT_FORM: AgentFormValues = {
  name: '',
  description: '',
  categoryEdit: null,
  memoryChanges: {},
  prompts: ensurePromptMarkers([], AGENT_PROMPT_MARKERS),
  promptOrder: null,
  reminderPrompts: [],
  libraryReminderIds: [],
  tools: [],
  shell: '',
  autoApproveTools: [],
  autoApproveShell: [],
  autoApprovePaths: [],
  subAgentsMode: 'allow',
  subAgentIds: [],
  subAgentOverrides: [],
  modelOverride: null,
  memoriesEnabled: null,
  shareUserDisplayNames: false,
  shareAgentDisplayNames: false,
  maskOtherAgents: false,
  customCss: '',
  scrollMode: null,
  themeColor: '',
  mathMode: null,
  chatWidth: null,
  codeBlockHighlighting: null,
  codeBlockLineNumbers: null,
  compactionPrompts: null,
  impersonationPrompts: null,
}

/** Builds the same defaults used by database creation, without saving them. */
export function newAgentFormValues(): AgentFormValues {
  const defaults = createDefaultAgent()
  return { ...EMPTY_AGENT_FORM, ...defaults, name: 'New agent' }
}

/** Maps a persisted agent document into editable form values.
 * Note: don't use undefined for controlled fields or they will
 * leak the previous agent's values. Use null to clear values,
 * otherwise react-hook-form will fall back to the field's captured
 * default.
 * Update: `AgentFormValues` has no optional fields anymore.
 */
export function agentToFormValues(
  agent: Doc<'agents'>,
  sets: AgentPromptSets,
): AgentFormValues {
  return {
    name: agent.name,
    description: agent.description ?? '',
    categoryEdit: null,
    memoryChanges: {},
    prompts: ensurePromptMarkers(sets.prompts, AGENT_PROMPT_MARKERS),
    promptOrder: (agent.promptOrder as OrderedItem[] | undefined) ?? null,
    reminderPrompts: sets.reminderPrompts,
    libraryReminderIds: agent.libraryReminderIds ?? [],
    tools: normalizeToolSelection(agent.tools),
    shell: agent.shell ?? '',
    autoApproveTools: agent.autoApprove?.tools ?? [],
    autoApproveShell: agent.autoApprove?.shell ?? [],
    autoApprovePaths: agent.autoApprove?.paths ?? [],
    subAgentsMode: agent.subAgents?.mode ?? 'allow',
    subAgentIds: agent.subAgents?.agentIds ?? [],
    subAgentOverrides: agent.subAgents?.overrides ?? [],
    modelOverride: agent.modelOverride ?? null,
    memoriesEnabled: agent.memoriesEnabled ?? null,
    shareUserDisplayNames: agent.shareUserDisplayNames ?? false,
    shareAgentDisplayNames: agent.shareAgentDisplayNames ?? false,
    maskOtherAgents: agent.maskOtherAgents ?? false,
    customCss: agent.customCss ?? '',
    scrollMode: agent.scrollMode ?? null,
    themeColor: agent.theme?.source ?? '',
    mathMode: agent.mathMode ?? null,
    chatWidth: agent.chatWidth ?? null,
    codeBlockHighlighting: agent.codeBlockHighlighting ?? null,
    codeBlockLineNumbers: agent.codeBlockLineNumbers ?? null,
    compactionPrompts: sets.compactionPrompts,
    impersonationPrompts: sets.impersonationPrompts,
  }
}

/** Splits the agent document fields from the prompt and reminder rows. */
export function splitAgentForm(values: AgentFormValues): {
  doc: AgentDocValues
  sets: AgentPromptSets
} {
  const {
    prompts,
    reminderPrompts,
    compactionPrompts,
    impersonationPrompts,
    categoryEdit: _categoryEdit,
    memoryChanges: _memoryChanges,
    ...doc
  } = values

  return {
    doc,
    sets: { prompts, reminderPrompts, compactionPrompts, impersonationPrompts },
  }
}

type Clearable<T> = { [K in keyof T]: T[K] | null }
type PatchFields = Clearable<Omit<UpdateAgentArgs, 'agentId' | 'unset'>>
type ClearableKey = keyof Omit<PatchFields, 'name'>
type Absent<T> = { [K in keyof T]: Exclude<T[K], null> | undefined }

/** Drops what the form holds as `null`. */
function omitNulls<T extends object>(values: T): Absent<T> {
  return Object.fromEntries(
    Object.entries(values).map(([key, value]) => [key, value ?? undefined]),
  ) as Absent<T>
}

/**
 * Maps the document half of the form into an update mutation payload. `null`
 * fields are cleared from the doc.
 */
export async function formValuesToPatch(
  agentId: Doc<'agents'>['_id'],
  values: AgentDocValues,
): Promise<UpdateAgentArgs> {
  const fields = await formValuesToFields(values)
  return { agentId, ...omitNulls(fields), unset: clearedFields(fields) }
}

/** Maps a new agent and all its prompt sets into one creation transaction. */
export async function formValuesToCreate(
  values: AgentFormValues,
): Promise<CreateAgentArgs> {
  const { doc, sets } = splitAgentForm(values)
  const fields = await formValuesToFields(doc)
  return {
    ...omitNulls(fields),
    name: doc.name,
    prompts: sets.prompts,
    reminderPrompts: sets.reminderPrompts,
    compactionPrompts: sets.compactionPrompts ?? undefined,
    impersonationPrompts: sets.impersonationPrompts ?? undefined,
  }
}

async function formValuesToFields(
  values: AgentDocValues,
): Promise<PatchFields> {
  const {
    themeColor,
    customCss,
    description,
    shell,
    autoApproveTools,
    autoApproveShell,
    autoApprovePaths,
    subAgentsMode,
    subAgentIds,
    subAgentOverrides,
    ...rest
  } = values

  const overrides = normalizeSubagentOverrides(subAgentOverrides)
  const fields: PatchFields = {
    ...rest,
    tools: normalizeToolSelection(rest.tools),
    description: description.trim() || null,
    customCss: customCss || null,
    shell: shell.trim() || null,
    theme: themeColor ? await snapshotTheme(themeColor) : null,
    autoApprove:
      autoApproveTools.length ||
      autoApproveShell.length ||
      autoApprovePaths.length
        ? {
            ...(autoApproveTools.length && { tools: autoApproveTools }),
            ...(autoApproveShell.length && { shell: autoApproveShell }),
            ...(autoApprovePaths.length && { paths: autoApprovePaths }),
          }
        : null,
    // Keep overrides even when no agents are enabled
    subAgents:
      subAgentsMode === 'deny' || subAgentIds.length || overrides.length
        ? {
            mode: subAgentsMode,
            agentIds: subAgentIds,
            ...(overrides.length && { overrides }),
          }
        : null,
  }

  return fields
}

/** The field names the form is asking to clear. */
function clearedFields(fields: PatchFields): ClearableKey[] {
  const { name: _name, ...clearable } = fields
  return (Object.keys(clearable) as ClearableKey[]).filter(
    (key) => clearable[key] === null,
  )
}
