'use node'

import { SEARCH_MEMORIES_TOOL_NAME, UPDATE_MEMORY_TOOL_NAME } from '@cv/core/const'
import { MEMORY_TEXT_LIMIT } from '@cv/core/memory-model'
import { TOOL_DESCRIPTIONS } from '@cv/core/types/tool-descriptions'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import type { MemoryTurn } from '../../validators/memoryTools'
import { search } from '../memory/search'

export async function createMemoryTool(
  name: string,
  ctx: ActionCtx,
  execution: MemoryTurn,
) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  if (name === SEARCH_MEMORIES_TOOL_NAME) {
    return tool({
      description: TOOL_DESCRIPTIONS[SEARCH_MEMORIES_TOOL_NAME],
      inputSchema: z.object({ query: z.string().trim().min(1).max(8192) }),
      execute: async ({ query }) => {
        const agentId = await ctx.runQuery(internal.memories._searchAgent,
          execution)
        const records = await search(ctx, agentId, query)
        await ctx.runQuery(internal.memories._searchAgent, execution)
        return records
      },
    })
  }
  const text = z.string().trim().min(1).max(MEMORY_TEXT_LIMIT)
  const target = { id: z.string(), revision: z.number().int().positive() }
  return tool({
    description: TOOL_DESCRIPTIONS[UPDATE_MEMORY_TOOL_NAME],
    inputSchema: z.object({
      change: z.discriminatedUnion('kind', [
        z.object({ kind: z.literal('add'), text }),
        z.object({ kind: z.literal('edit'), ...target, text }),
        z.object({ kind: z.literal('delete'), ...target }),
      ]),
    }),
    execute: async ({ change }, { toolCallId }) => {
      const input = change.kind === 'add'
        ? change
        : { ...change, id: change.id as Id<'agentMemories'> }
      return ctx.runMutation(internal.memories._toolChange, {
        execution,
        callId: toolCallId,
        change: input,
      })
    },
  })
}
