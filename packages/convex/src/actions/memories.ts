'use node'

import { internalAction } from '../_generated/server'
import { indexMemoryArgs } from '../validators/memories'

export const _index = internalAction({
  args: indexMemoryArgs.fields,
  handler: async (ctx, args) => {
    const { indexMemory } = await import('../model/memory/search')
    await indexMemory(ctx, args)
  },
})
