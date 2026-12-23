'use node'

import type { ModelMessage } from '@ai-sdk/provider-utils'

import { error } from '../../errors'
import { estimateTokens } from '../context'
import { insertApprovalNoteMessages } from './historyApprovals'
import { contextThreshold, estimateMessageTokens, estimateToolTokens, type RequestToEstimate, requestToolDefinitions } from './requestTokens'

export type TrimHistoryOptions = RequestToEstimate & {
  contextWindow: number
  enforceContextWindow?: boolean
}

type RecallTrim = {
  notes: Pick<ReadonlyMap<ModelMessage, unknown>, 'has'>
  pending?: ModelMessage
}

/** Removes whole history turns while keeping the latest input and its replies. */
export async function trimProviderHistory(
  history: ModelMessage[],
  fixed: TrimHistoryOptions,
  approvalNotes = new Map<string, string>(),
  recall?: RecallTrim,
  currentPolicy?: ModelMessage,
) {
  const turns = groupTurns(history, recall).map((turn) =>
    insertApprovalNoteMessages(turn, approvalNotes)
  )
  if (turns.length <= 1 && !fixed.enforceContextWindow && !recall?.pending) {
    return { messages: turns.flat() }
  }
  const costs = await Promise.all(
    turns.map(async (turn) => {
      const costs = await Promise.all(
        turn.map((message) =>
          message === recall?.pending ? 0 : estimateMessageTokens(message)
        ),
      )
      return costs.reduce((total, cost) => total + cost, 0)
    }),
  )
  let total = (await fixedTokens(fixed)) + costs.reduce((sum, cost) => sum + cost, 0)
  const threshold = contextThreshold(fixed.contextWindow)
  let start = 0

  let retainPolicy = false
  const policyCost = currentPolicy ? await estimateMessageTokens(currentPolicy) : 0
  while (total > threshold && start < turns.length - 1) {
    if (currentPolicy && turns[start].includes(currentPolicy)) {
      retainPolicy = true
      total += policyCost
    }
    total -= costs[start++]
  }

  if (fixed.enforceContextWindow && total > fixed.contextWindow) {
    error('Operation instructions and required context exceed the model context window',
      413) // prettier-ignore
  }

  return {
    messages: [
      ...(retainPolicy && currentPolicy ? [currentPolicy] : []),
      ...turns.slice(start).flat(),
    ],
    remainingTokens: Math.max(0, threshold - total),
  }
}

function groupTurns(history: ModelMessage[], recall?: RecallTrim) {
  const turns: ModelMessage[][] = []
  let start = 0
  let hasReply = false

  for (const [index, message] of history.entries()) {
    if (message.role === 'assistant') hasReply = true
    if (message.role === 'user' && hasReply && !recall?.notes.has(message)) {
      let split = index
      while (split > start && history[split - 1].role === 'system') split--
      turns.push(history.slice(start, split))
      start = split
      hasReply = false
    }
  }

  if (start < history.length) turns.push(history.slice(start))
  return turns
}

async function fixedTokens(request: RequestToEstimate) {
  const definitions = await requestToolDefinitions(request)
  const costs = await Promise.all([
    estimateTokens(request.systemPrompt ?? ''),
    ...request.messages.map((message) => estimateMessageTokens(message)),
    ...definitions.map(estimateToolTokens),
  ])
  return costs.reduce((sum, cost) => sum + cost, 0)
}
