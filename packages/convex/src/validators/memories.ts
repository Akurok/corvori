import { type Infer, v } from 'convex/values'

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
  model: v.string(),
  embedding: v.array(v.float64()),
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

export const memoryExcerpt = v.object({
  id: v.id('agentMemories'),
  revision: v.number(),
  text: v.string(),
})
export type MemoryExcerpt = Infer<typeof memoryExcerpt>

export const indexMemoryArgs = v.object({
  id: v.id('agentMemories'),
  revision: v.number(),
  attempt: v.optional(v.number()),
})
export type IndexMemoryArgs = Infer<typeof indexMemoryArgs>

export const installVectorArgs = v.object({
  id: v.id('agentMemories'),
  revision: v.number(),
  embedding: v.array(v.float64()),
})
export const searchVectorHits = v.array(v.id('memoryVectors'))
export const memoryCandidatesArgs = v.object({
  agentId: v.id('agents'),
  keywords: v.string(),
  hits: searchVectorHits,
})
