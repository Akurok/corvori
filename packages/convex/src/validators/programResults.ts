import { type Infer, v } from 'convex/values'
import { streamExecutionArgsValidator } from './streams'

export const programResultSchema = v.object({
  sessionId: v.id('sessions'),
  number: v.number(),
  messageId: v.id('messages'),
  contentId: v.id('messageContents'),
  version: v.number(),
  toolCallId: v.string(),
  cellId: v.string(),
  storageId: v.id('_storage'),
  bytes: v.number(),
})

export const commitProgramResultValidator = streamExecutionArgsValidator.extend(
  {
    toolCallId: v.string(),
    cellId: v.string(),
    bootId: v.string(),
    storageId: v.optional(v.id('_storage')),
    bytes: v.number(),
    preview: v.string(),
  },
)

export type CommitProgramResultArgs = Infer<typeof commitProgramResultValidator>

export const loadProgramResultValidator = streamExecutionArgsValidator.extend({
  id: v.string(),
})

export type LoadProgramResultArgs = Infer<typeof loadProgramResultValidator>
