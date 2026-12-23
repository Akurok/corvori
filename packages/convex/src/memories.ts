import { MEMORY_PAGE_SIZE } from '@cv/core/memory-model'
import { v } from 'convex/values'

import { internalMutation, internalQuery } from './_generated/server'
import { authMutation, authQuery } from './functions'
import { saveRecall, searchAgent, toolChange } from './model/memory/access'
import { candidates, semanticRecords } from './model/memory/candidates'
import { cancelModel, countMemories, currentOperation, disableModel, modelStatus, progress, retryModel, startModel, step } from './model/memory/operations'
import { applyChanges as applyMemoryChanges, cleanBank, listMemories } from './model/memory/records'
import { active, cleanGeneration, installVector, retryIndex, settings, workItem } from './model/memory/vectors'
import { requireOwnedAgent } from './model/session/sessionAccess'
import { indexMemoryArgs, installVectorArgs, memoryChangesArgs, memoryExcerpt, memoryListArgs, memorySemanticResultsArgs } from './validators/memories'
import { operationKey, progressArgs, retryArgs, startModelArgs } from './validators/memoryModels'
import { memoryToolChangeArgs, memoryTurn } from './validators/memoryTools'

const agentId = v.id('agents')

export const list = authQuery({
  args: memoryListArgs.fields,
  handler: listMemories,
})

export const semanticResults = authQuery({
  args: memorySemanticResultsArgs.fields,
  handler: async (ctx, { agentId, hits }) => {
    await requireOwnedAgent(ctx, agentId)
    const selected = [...new Set(hits.slice(0, MEMORY_PAGE_SIZE))]
    return semanticRecords(ctx, agentId, selected)
  },
})

export const applyChanges = authMutation({
  args: memoryChangesArgs.fields,
  handler: applyMemoryChanges,
})

export const model = authQuery({
  args: {},
  handler: modelStatus
})

export const count = authQuery({
  args: {},
  handler: countMemories
})

export const start = authMutation({
  args: startModelArgs.fields,
  handler: startModel
})

export const disable = authMutation({
  args: {},
  handler: disableModel
})

export const cancel = authMutation({
  args: { id: v.string() },
  handler: cancelModel
})

export const retry = authMutation({
  args: retryArgs.fields,
  handler: retryModel
})

export const _step = internalMutation({
  args: operationKey.fields,
  handler: step
})

export const _operation = internalQuery({
  args: operationKey.fields,
  handler: currentOperation,
})

export const _progress = internalMutation({
  args: progressArgs.fields,
  handler: progress,
})

export const _cleanGeneration = internalMutation({
  args: { generation: v.string() },
  handler: cleanGeneration,
})

export const _searchIndex = internalQuery({
  args: { agentId },
  handler: async (ctx, { agentId }) => {
    const index = active(await settings(ctx))
    if (!index) return null
    const record = await ctx.db.query('agentMemories')
      .withIndex('by_agent_updated', q => q.eq('agentId', agentId)).first()
    return record ? index : null
  },
})

export const _retryIndex = internalMutation({
  args: indexMemoryArgs.fields,
  handler: retryIndex,
})

export const _get = internalQuery({
  args: { id: v.id('memoryVectors'), operation: v.optional(v.string()) },
  handler: (ctx, { id, operation }) => workItem(ctx, id, operation),
})

export const _installVector = internalMutation({
  args: installVectorArgs.fields,
  handler: installVector,
})

export const _clean = internalMutation({
  args: { agentId },
  handler: (ctx, args) => cleanBank(ctx, args.agentId),
})

export const _candidates = internalQuery({
  args: memorySemanticResultsArgs.fields,
  handler: candidates,
})

export const _searchAgent = internalQuery({
  args: memoryTurn.fields,
  handler: searchAgent,
})

export const _toolChange = internalMutation({
  args: memoryToolChangeArgs.fields,
  handler: (ctx, args) => toolChange(ctx, args.execution, args.callId, args.change),
})

export const _saveRecall = internalMutation({
  args: {
    execution: memoryTurn,
    recalled: v.array(memoryExcerpt),
  },
  handler: (ctx, args) => saveRecall(ctx, args.execution, args.recalled),
})
