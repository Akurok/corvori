import {
  type AgentFormValues,
  type AgentPromptSets,
  formValuesToCreate,
  formValuesToPatch,
  splitAgentForm,
} from '@/components/chat/entities/agent/agent-form'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { CreateAgentArgs, UpdateAgentArgs } from '@cv/convex/validators/agents'
import type { MemoryChangesArgs } from '@cv/convex/validators/memories'
import { dequal } from 'dequal'
import type { DeepPartial } from 'react-hook-form'

import { getCreatedAgentId, setCreatedAgentId } from './agent-editor-store'

export type AgentSaveOptions = {
  agentId: Id<'agents'> | null
  newAgent: boolean
  pendingAvatar: File | null
  avatarCleared: boolean
  defaults?: DeepPartial<AgentFormValues>
}

export type AgentSaveActions = {
  create: (args: CreateAgentArgs) => Promise<Id<'agents'>>
  update: (args: UpdateAgentArgs) => Promise<unknown>
  savePromptSets: (id: Id<'agents'>, sets: AgentPromptSets) => Promise<void>
  saveMemories: (args: MemoryChangesArgs) => Promise<unknown>
  clearAvatar: (args: { agentId: Id<'agents'> }) => Promise<unknown>
  uploadAvatar: (id: Id<'agents'>, file: File) => Promise<unknown>
}

/** Saves staged settings and reuses a created ID when an avatar upload is retried. */
export async function persistAgentSettings(
  userId: string,
  values: AgentFormValues,
  options: AgentSaveOptions,
  actions: AgentSaveActions,
): Promise<Id<'agents'>> {
  let id = options.newAgent
    ? (getCreatedAgentId(userId) as Id<'agents'> | undefined)
    : options.agentId

  if (!options.newAgent && !id) throw new Error('Select an agent to save.')

  const changes = Object.values(values.memoryChanges ?? {})
  const onlyMemories = changes.length > 0
    && dequal({ ...values, memoryChanges: {} }, options.defaults)
  const category = values.categoryEdit ? { categoryEdit: values.categoryEdit } : {}
  if (!id) {
    id = await actions.create({ ...await formValuesToCreate(values), ...category })
    setCreatedAgentId(userId, id)
  } else if (!onlyMemories) {
    const { doc, sets } = splitAgentForm(values)
    await actions.update({ ...await formValuesToPatch(id, doc), ...category })
    await actions.savePromptSets(id, sets)
  }

  if (options.pendingAvatar) {
    await actions.uploadAvatar(id, options.pendingAvatar)
  } else if (options.avatarCleared) {
    await actions.clearAvatar({ agentId: id })
  }

  // Write the batch last so a failed prompt or avatar save can be retried safely.
  if (changes.length) await actions.saveMemories({ agentId: id, changes })
  return id
}
