import { paginationOptsValidator } from 'convex/server'
import { v } from 'convex/values'

import { internalMutation, internalQuery } from './_generated/server'
import { authMutation, authQuery } from './functions'
import { saveRecall, searchAgent, toolChange } from './model/memory/access'
import { candidates } from './model/memory/candidates'
import { changeMemory, cleanBank, installVector } from './model/memory/records'
import { requireOwnedAgent } from './model/session/sessionAccess'
import { installVectorArgs, memoryCandidatesArgs, memoryChange, memoryExcerpt } from './validators/memories'
import { memoryToolChangeArgs, memoryTurn } from './validators/memoryTools'

const agentId = v.id('agents')

export const list = authQuery({
  args: { agentId, paginationOpts: paginationOptsValidator },
  handler: async (ctx, args) => {
    await requireOwnedAgent(ctx, args.agentId)
    return ctx.db.query('agentMemories').withIndex('by_agent_updated',
      q => q.eq('agentId', args.agentId)).order('desc').paginate(
        args.paginationOpts,
      )
  },
})

export const change = authMutation({
  args: { agentId, change: memoryChange },
  handler: async (ctx, args) => {
    await requireOwnedAgent(ctx, args.agentId)
    return changeMemory(ctx, args.agentId, args.change)
  },
})

export const _hasRecords = internalQuery({
  args: { agentId },
  handler: async (ctx, { agentId }) =>
    !!await ctx.db.query('agentMemories')
      .withIndex('by_agent_updated', q => q.eq('agentId', agentId)).first(),
})
export const _get = internalQuery({
  args: { id: v.id('agentMemories') },
  handler: (ctx, { id }) => ctx.db.get(id),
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
  args: memoryCandidatesArgs.fields,
  handler: candidates,
})
export const _searchAgent = internalQuery({
  args: memoryTurn.fields,
  handler: searchAgent,
})
export const _toolChange = internalMutation({
  args: memoryToolChangeArgs.fields,
  handler: (ctx, args) =>
    toolChange(ctx, args.execution, args.callId, args.change),
})
export const _saveRecall = internalMutation({
  args: {
    execution: memoryTurn,
    recalled: v.array(memoryExcerpt),
  },
  handler: (ctx, args) => saveRecall(ctx, args.execution, args.recalled),
})
