'use node'

import { action, internalAction } from '../_generated/server'
import { indexMemoryArgs, memorySemanticSearchArgs } from '../validators/memories'
import { stopArgs, workArgs } from '../validators/memoryModels'

export const searchByMeaning = action({
  args: memorySemanticSearchArgs.fields,
  handler: async (ctx, args) => {
    const { searchByMeaning } = await import('../model/memory/search')
    return searchByMeaning(ctx, args)
  },
})

export const _index = internalAction({
  args: indexMemoryArgs.fields,
  handler: async (ctx, args) => {
    const { indexMemory } = await import('../model/memory/worker')
    await indexMemory(ctx, args)
  },
})

export const _work = internalAction({
  args: workArgs.fields,
  handler: async (ctx, args) => {
    const { work } = await import('../model/memory/worker')
    return work(ctx, args)
  },
})

export const _stop = internalAction({
  args: stopArgs.fields,
  handler: async (_ctx, args) => {
    const { postSidecar } = await import('../model/sidecar')
    await postSidecar('/embeddings/stop', args, AbortSignal.timeout(8000))
  },
})
