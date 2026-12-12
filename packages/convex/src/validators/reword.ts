import { REWORD_CONTEXT_STOPS } from '@cv/core/reword'
import { type Infer, v } from 'convex/values'

import { partAddressValidator } from './messages'
import { reasoningEffortValidator } from './providers'

const contextLimit = v.union(...REWORD_CONTEXT_STOPS.map((stop) => v.literal(stop)))
const contextSettings = v.object({
  before: contextLimit,
  after: contextLimit,
  includeFullMessage: v.boolean(),
})

export const rewordArgs = v.object({
  messageId: v.id('messages'),
  version: v.number(),
  part: partAddressValidator,
  selection: v.string(),
  prompt: v.string(),
  modelId: v.string(),
  effort: v.optional(reasoningEffortValidator),
  context: v.union(contextLimit, contextSettings),
})

export type RewordArgs = Infer<typeof rewordArgs>

export const rewordReadArgs = v.object({
  ...rewordArgs.fields,
  context: contextSettings,
  subject: v.string(),
})

export type RewordReadArgs = Infer<typeof rewordReadArgs>

export const rewordHistoryArgs = v.object({
  sessionId: v.id('sessions'),
  floor: v.number(),
  upper: v.number(),
  order: v.union(v.literal('asc'), v.literal('desc')),
  cursor: v.union(v.string(), v.null()),
})

export type RewordHistoryArgs = Infer<typeof rewordHistoryArgs>
