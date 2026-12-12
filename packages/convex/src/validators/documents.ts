import { defineTable } from 'convex/server'
import { type Infer, v } from 'convex/values'
import { reasoningEffortValidator } from './providers'
import { streamExecutionArgsValidator } from './streams'

const id = v.id('documents')
const user = v.id('users')
const title = v.string()
const optionalText = v.optional(title)
const file = v.id('_storage')
const page = { documentId: id }
const chunkStorage = {
  indexId: v.id('documentBlockIndex'),
  parts: v.array(v.id('documentParts')),
}
export const reclaimArgs = v.object({
  chunks: v.array(v.object({ ...chunkStorage, marker: v.id('documentRetentions') })),
  table: v.union(v.literal('documentHeads'), v.literal('documentHistory')),
  cursor: v.union(v.null(), v.string()),
})
export type ReclaimArgs = Infer<typeof reclaimArgs>
const chunk = v.object({
  ...chunkStorage,
  count: v.number(),
  words: v.number(),
  characters: v.number(),
  headings: v.array(v.object({ uid: title, title })),
})
export type Chunk = Infer<typeof chunk>
const snapshot = { chunks: v.array(chunk), preview: title }
const details = {
  title,
  label: optionalText,
  icon: optionalText,
  cover: optionalText,
  instructions: optionalText,
  agentId: v.optional(v.id('agents')),
  parentId: v.optional(id),
  position: v.number(),
  archived: v.boolean(),
}
const edit = v.union(v.literal('replace'), v.literal('insert'), v.literal('delete'),
  v.literal('move'))
const preferences = {
  pins: v.array(id),
  inherit: v.boolean(),
  previous: v.optional(v.boolean()),
}
export const referenceArgs = v.object({ ...page, ...preferences })
export type ReferenceArgs = Infer<typeof referenceArgs>

export const tables = {
  documentWritingSettings: defineTable(referenceArgs).index('page', ['documentId']),
  documents: defineTable({
    ...details,
    ownerId: user,
    updatedAt: v.number(),
    preview: title,
    sessionId: v.optional(v.id('sessions')),
  })
    .index('owner', ['ownerId']).index('children', ['parentId']),
  documentHeads: defineTable({
    ...page,
    ...snapshot,
    revision: v.number(),
    lastWrite: optionalText,
  })
    .index('page', ['documentId']),
  documentBlockIndex: defineTable({ ids: v.array(title) }),
  documentStages: defineTable({
    ...page,
    userId: user,
    revision: v.number(),
    key: title,
    sequence: v.number(),
    chunks: v.array(chunk),
    preview: title,
  }).index('page', ['documentId']),
  documentRetentions: defineTable({
    part: v.id('documentParts'),
    extra: v.optional(v.number()),
  }).index('part', ['part']),
  documentParts: defineTable({ ...page, body: title }).index('page', ['documentId']),
  documentGrants: defineTable({ ...page, userId: user }).index('page', ['documentId'])
    .index('member', ['userId']),
  documentInvites: defineTable({ ...page, hash: title }).index('page', ['documentId'])
    .index('token', ['hash']),
  documentPresence: defineTable({
    ...page,
    userId: user,
    uid: title,
    offset: v.number(),
    time: v.number(),
  })
    .index('page', ['documentId', 'userId']),
  documentHistory: defineTable({ ...page, ...snapshot, title, author: user }).index(
    'page',
    ['documentId'],
  ),
  documentAssets: defineTable({ ...page, storageId: file, name: title, key: title })
    .index('storage', ['storageId'])
    .index('page', ['documentId']).index('asset', ['documentId', 'key']),
  documentCreations: defineTable({ ...page, receipt: title })
    .index('page', ['documentId']).index('receipt', ['receipt']),
  documentProposals: defineTable({
    ...page,
    action: edit,
    target: title,
    after: optionalText,
    original: title,
    replacement: optionalText,
    state: v.union(v.literal('pending'), v.literal('accepted'), v.literal('dismissed'),
      v.literal('stale'), v.literal('undone')),
    author: user,
    uid: title,
    revision: v.number(),
    receipt: title,
    group: optionalText,
    previous: optionalText,
    next: optionalText,
    rank: v.optional(v.number()),
  })
    .index('page', ['documentId', 'state']).index('receipt', ['receipt']),
  documentCompletions: defineTable({
    ...page,
    userId: user,
    key: title,
    text: title,
    sources: v.optional(v.array(id)),
  })
    .index('page', ['documentId']).index('key', ['userId', 'key']),
}
export const moveArgs = v.object({
  ...page,
  parentId: v.union(id, v.null()),
  beforeId: v.optional(id),
})
export type Move = Infer<typeof moveArgs>

export const updateArgs = v.object({
  ...page,
  title: optionalText,
  label: optionalText,
  icon: optionalText,
  cover: optionalText,
  instructions: optionalText,
  agentId: v.optional(v.union(v.id('agents'), v.null())),
  parentId: v.optional(v.union(id, v.null())),
  position: v.optional(v.number()),
  archived: v.optional(v.boolean()),
})
export const windowArgs = v.object({ ...page, start: v.number(), end: v.number() })
export const stageArgs = v.object({
  ...page,
  revision: v.number(),
  key: title,
  sequence: v.number(),
  content: title,
})
export type Stage = Infer<typeof stageArgs>
export const saveArgs = v.object({
  ...windowArgs.fields,
  revision: v.number(),
  content: title,
  stages: v.optional(v.array(v.id('documentStages'))),
  step: v.optional(v.boolean()),
  key: title,
})
export const presenceArgs = v.object({ ...page, uid: title, offset: v.number() })
export const reviewArgs = v.object({
  ...page,
  ids: v.array(v.id('documentProposals')),
  decision: v.union(v.literal('accept'), v.literal('dismiss'), v.literal('undo')),
})
export const assetArgs = v.object({ ...page, storageId: file, name: title, userId: user })
export const assetRead = v.object({ ...page, subject: title, key: optionalText })
export const partialArgs = v.object({
  ...page,
  userId: user,
  key: title,
  text: title,
  sources: v.optional(v.array(id)),
})
const point = { uid: title, offset: v.number() }
const limit = v.union(v.literal('full'), v.number())
export const generationArgs = v.object({
  ...page,
  modelId: title,
  effort: v.optional(reasoningEffortValidator),
  prompt: title,
  selection: title,
  key: title,
  operation: v.union(v.literal('continue'), v.literal('reword'), v.literal('insert')),
  revision: v.number(),
  from: v.object(point),
  to: v.object(point),
  before: limit,
  after: limit,
  anchor: v.optional(v.object({ ...point, fingerprint: title })),
})
export type Generation = Infer<typeof generationArgs>
export const sourceArgs = v.object({ ...page, userId: user, sources: v.array(id) })
export const chunkArgs = v.object({
  ...page,
  userId: user,
  source: id,
  index: v.number(),
  revision: v.number(),
  part: v.number(),
})
export type ChunkArgs = Infer<typeof chunkArgs>
export const planArgs = v.object({
  ...page,
  userId: user,
  revision: v.number(),
  from: title,
  to: title,
})
export type PlanArgs = Infer<typeof planArgs>
export const writingContext = v.object({ ...page, subject: title, modelId: title })
export const writingArgs = v.object({
  ...page,
  prompt: title,
  selection: title,
  before: title,
  after: title,
  modelId: title,
  effort: v.optional(reasoningEffortValidator),
  continuation: v.optional(title),
  streamKey: optionalText,
})
export type Save = Infer<typeof saveArgs>
export type Update = Infer<typeof updateArgs>
export type Review = Infer<typeof reviewArgs>
export type Writing = Infer<typeof writingArgs>

export const toolArgs = v.object({
  execution: streamExecutionArgsValidator,
  callId: title,
  name: title,
  documentId: v.optional(id),
  query: optionalText,
  cursor: v.optional(v.number()),
  offset: v.optional(v.number()),
  revision: v.optional(v.number()),
  target: optionalText,
  after: optionalText,
  action: v.optional(edit),
  text: optionalText,
  source: optionalText,
  kind: optionalText,
  immediate: v.optional(v.boolean()),
})
export type ToolArgs = Infer<typeof toolArgs>
