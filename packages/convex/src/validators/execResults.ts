import { type Infer, v } from 'convex/values'
import { streamExecutionArgsValidator } from './streams'

export const execResultSchema = v.object({
  sessionId: v.id('sessions'),
  number: v.number(),
  messageId: v.id('messages'),
  contentId: v.id('messageContents'),
  version: v.number(),
  toolCallId: v.string(),
  cellId: v.string(),
  sequence: v.optional(v.number()),
  storageId: v.id('_storage'),
  bytes: v.number(),
})

export const commitExecResultValidator = streamExecutionArgsValidator.extend(
  {
    toolCallId: v.string(),
    cellId: v.string(),
    bootId: v.string(),
    sequence: v.optional(v.number()),
    storageId: v.optional(v.id('_storage')),
    bytes: v.number(),
    preview: v.string(),
  },
)

export type CommitExecResultArgs = Infer<typeof commitExecResultValidator>

export const loadExecResultValidator = streamExecutionArgsValidator.extend({
  id: v.string(),
})

export type LoadExecResultArgs = Infer<typeof loadExecResultValidator>
