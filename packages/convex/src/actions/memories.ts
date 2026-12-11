'use node'

import { action, internalAction } from '../_generated/server'
import { indexMemoryArgs, memorySemanticSearchArgs } from '../validators/memories'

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
    const { indexMemory } = await import('../model/memory/search')
    await indexMemory(ctx, args)
  },
})
