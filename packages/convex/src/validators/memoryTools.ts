import { type Infer, v } from 'convex/values'

import { memoryChange } from './memories'
import { streamExecutionArgsValidator } from './streams'

export const memoryTurn = v.object({
  ...streamExecutionArgsValidator.fields,
  messageId: v.id('messages'),
})
export type MemoryTurn = Infer<typeof memoryTurn>

export const memoryToolChangeArgs = v.object({
  execution: memoryTurn,
  callId: v.string(),
  change: memoryChange,
})
