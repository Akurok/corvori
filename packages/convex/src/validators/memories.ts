import { paginationOptsValidator } from 'convex/server'
import { type Infer, v } from 'convex/values'
import { memoryIndex } from './memoryModels'

export const memoryListArgs = v.object({
  agentId: v.id('agents'),
  search: v.optional(v.string()),
  paginationOpts: paginationOptsValidator,
})
export type MemoryListArgs = Infer<typeof memoryListArgs>

export const memorySemanticSearchArgs = v.object({
  agentId: v.id('agents'),
  query: v.string(),
})
export type MemorySemanticSearchArgs = Infer<typeof memorySemanticSearchArgs>

export const memorySchema = v.object({
  agentId: v.id('agents'),
  text: v.string(),
  revision: v.number(),
  updatedAt: v.number(),
})

export const memoryVectorSchema = v.object({
  memoryId: v.id('agentMemories'),
  agentId: v.id('agents'),
  revision: v.number(),
  ...memoryIndex.fields,
  scope: v.string(),
  pending: v.boolean(),
  harrier: v.optional(v.array(v.float64())),
  granite: v.optional(v.array(v.float64())),
})

export const memoryChange = v.union(
  v.object({ kind: v.literal('add'), text: v.string() }),
  v.object({
    kind: v.literal('edit'),
    id: v.id('agentMemories'),
    revision: v.number(),
    text: v.string(),
  }),
  v.object({
    kind: v.literal('delete'),
    id: v.id('agentMemories'),
    revision: v.number(),
  }),
)

export type MemoryChange = Infer<typeof memoryChange>

export const memoryChangesArgs = v.object({
  agentId: v.id('agents'),
  changes: v.array(memoryChange),
})
export type MemoryChangesArgs = Infer<typeof memoryChangesArgs>

export const memoryExcerpt = v.object({
  id: v.id('agentMemories'),
  revision: v.number(),
  text: v.string(),
})
export type MemoryExcerpt = Infer<typeof memoryExcerpt>

export const indexMemoryArgs = v.object({
  id: v.id('memoryVectors'),
  attempt: v.optional(v.number()),
})
export type IndexMemoryArgs = Infer<typeof indexMemoryArgs>

export const installVectorArgs = v.object({
  id: v.id('memoryVectors'),
  operation: v.optional(v.string()),
  embedding: v.array(v.float64()),
})

export const searchVectorHits = v.array(v.id('memoryVectors'))

export const memorySemanticResultsArgs = v.object({
  agentId: v.id('agents'),
  hits: searchVectorHits,
})
