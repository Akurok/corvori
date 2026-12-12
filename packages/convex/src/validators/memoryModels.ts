import { type Infer, v } from 'convex/values'

export const modelId = v.union(v.literal('harrier'), v.literal('granite'))
export const memoryIndex = v.object({
  generation: v.string(),
  model: modelId,
  modelRevision: v.string(),
})
export type MemoryIndex = Infer<typeof memoryIndex>

export const operationKey = v.object({ id: v.string(), step: v.number() })
export type OperationKey = Infer<typeof operationKey>

export const operation = v.object({
  ...operationKey.fields,
  target: memoryIndex,
  download: v.boolean(),
  bytes: v.number(),
  phase: v.union(v.literal('install'), v.literal('index')),
  cursor: v.optional(v.string()),
  scanned: v.boolean(),
  processed: v.number(),
  attempts: v.number(),
})
export type Operation = Infer<typeof operation>

export const memorySettings = v.object({
  enabled: v.boolean(),
  selected: v.optional(memoryIndex),
  installed: v.array(v.string()),
  operation: v.optional(operation),
  failure: v.optional(v.object({
    id: v.string(),
    model: modelId,
    message: v.string(),
    download: v.boolean(),
  })),
})

export const startModelArgs = v.object({ model: modelId, download: v.boolean() })
export type StartModelArgs = Infer<typeof startModelArgs>
export const retryArgs = v.object({ id: v.string(), download: v.boolean() })
export type RetryArgs = Infer<typeof retryArgs>
export const stopArgs = v.object({
  id: v.optional(v.string()),
  model: v.optional(modelId),
})
export const workArgs = v.object({
  ...operationKey.fields,
  ids: v.array(v.id('memoryVectors')),
})
export type WorkArgs = Infer<typeof workArgs>
export const progressArgs = v.object({
  ...operationKey.fields,
  bytes: v.optional(v.number()),
  ready: v.optional(v.boolean()),
  missing: v.optional(v.boolean()),
  error: v.optional(v.string()),
  transient: v.optional(v.boolean()),
  processed: v.optional(v.number()),
})
export type ProgressArgs = Infer<typeof progressArgs>
