'use node'

import type { ModelMessage, SystemModelMessage } from '@ai-sdk/provider-utils'
import { systemNote } from '@cv/core/utils/blocks'
import type { UIMessage } from 'ai'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import type { MemoryExcerpt } from '../../validators/memories'
import type { MemoryIndex } from '../../validators/memoryModels'
import type { StreamExecutionArgs } from '../../validators/streams'
import type { MessageWithParts } from '../messageContents'
import { textFromParts } from '../messages'
import { estimateMessageTokens } from '../stream/requestTokens'
import type { StreamContext } from '../stream/types'
import { recallExcerpts } from './ranking'
import { search } from './search'

export type PrefetchedRecall = {
  query: string
  promise: Promise<MemoryExcerpt[]>
}

/** Starts automatic memory recall early so embedding and vector search overlap setup. */
export function startSpeculativeRecall(
  ctx: ActionCtx,
  data: StreamContext,
): PrefetchedRecall | undefined {
  const { agent, output, stream } = data
  if (stream.command.kind !== 'invoke' && stream.command.kind !== 'retry') return
  if (!data.memoryReady || !agent.memoriesEnabled) return
  if (output.metadata?.recalledMemories) return
  if (!data.memorySearchIndex || !data.recallQuery) return

  const query = data.recallQuery
  const promise = search(ctx, agent._id, query, true, data.memorySearchIndex)
    .catch(() => [] as MemoryExcerpt[])
  return { query, promise }
}

type RecallPlan = {
  replyId: Id<'messages'>
  anchors: Map<string, MemoryExcerpt[]>
  query: string
}

export function planRecall(data: StreamContext, history: MessageWithParts[]) {
  const { agent, output, stream } = data
  if (stream.command.kind !== 'invoke' && stream.command.kind !== 'retry') return

  const anchors = new Map<string, MemoryExcerpt[]>()
  const seenReplies = new Set<string>()
  for (const [index, row] of history.entries()) {
    if (seenReplies.has(row._id)) continue
    const excerpts = replayableExcerpts(row, agent._id)
    if (!excerpts?.length) continue
    seenReplies.add(row._id)
    anchors.set(turnStartId(history, index) ?? row._id, excerpts)
  }

  const active = replayableExcerpts(output, agent._id)
  if (active?.length && !seenReplies.has(output._id)) {
    anchors.set(turnStartId(history, history.length) ?? output._id, active)
  }

  const canRecall = data.memoryReady && agent.memoriesEnabled
    && !output.metadata?.recalledMemories
    && !active?.length
  const query = canRecall ? recallQuery(history) : ''
  if (query) {
    anchors.set(turnStartId(history, history.length) ?? output._id, [])
  }
  if (anchors.size) return { anchors, query, replyId: output._id }
}

function replayableExcerpts(
  row: MessageWithParts,
  agentId: Id<'agents'>,
) {
  if (!row.metadata?.replayRecalledMemories) return
  if (row.role !== 'assistant' || row.type || row.hidden) return
  if (row.sender.type !== 'agent' || row.sender.id !== agentId) return
  return row.metadata.recalledMemories
}

function isUserInput(row: MessageWithParts) {
  return row.role === 'user' && !row.type && !row.hidden
}

/** Finds the first user message in the contiguous input run right before `index`. */
function turnStartId(history: MessageWithParts[], index: number) {
  let start = index
  while (start > 0 && isUserInput(history[start - 1])) start--
  return start < index ? history[start]._id : undefined
}

function recallQuery(history: MessageWithParts[]) {
  const input = [...history].reverse().find(isUserInput)
  return input ? textFromParts(input.parts).trim() : ''
}

type RecallHistory = {
  messages: ModelMessage[]
  notes: Map<ModelMessage, MemoryExcerpt[]>
  pending?: ModelMessage
}

/** Inserts the same provider-only note before the reply on first use and replay. */
export async function convertRecallHistory(
  rows: UIMessage[],
  plan: RecallPlan | undefined,
  convert: (rows: UIMessage[]) => Promise<ModelMessage[]>,
): Promise<RecallHistory> {
  const notes = new Map<ModelMessage, MemoryExcerpt[]>()
  if (!plan) return { messages: await convert(rows), notes }

  const history: RecallHistory = { messages: [], notes }
  const anchors = new Map(plan.anchors)
  let start = 0
  for (const [index, row] of rows.entries()) {
    const excerpts = anchors.get(row.id)
    if (!excerpts) continue
    anchors.delete(row.id)
    await appendConverted(history.messages, convert, rows.slice(start, index))
    appendNote(history, excerpts)
    start = index
  }
  await appendConverted(history.messages, convert, rows.slice(start))

  // The live reply has no history row until it produces its first parts.
  const live = anchors.get(plan.replyId)
  if (live) appendNote(history, live)
  return history
}

async function appendConverted(
  messages: ModelMessage[],
  convert: (rows: UIMessage[]) => Promise<ModelMessage[]>,
  rows: UIMessage[],
) {
  if (!rows.length) return
  for (const message of await convert(rows)) messages.push(message)
}

function appendNote(history: RecallHistory, excerpts: MemoryExcerpt[]) {
  const note = recallNote(excerpts)
  history.notes.set(note, excerpts)
  history.messages.push(note)
  if (!excerpts.length) history.pending = note
}

function recallNote(excerpts: MemoryExcerpt[]): SystemModelMessage {
  const bullets = excerpts.map(({ text }) => formatMemoryBullet(text))
  return {
    role: 'system',
    content: systemNote('Relevant memories:', ...bullets),
  }
}

function formatMemoryBullet(text: string) {
  return `- ${text.replace(/\n/g, '\n  ')}`
}

/** Renders each ID once, using the earliest snapshot that survived trimming. */
export function retainedRecall(
  messages: ModelMessage[],
  notes: ReadonlyMap<ModelMessage, MemoryExcerpt[]>,
) {
  const seen = new Set<Id<'agentMemories'>>()
  const rendered: ModelMessage[] = []
  let pendingIndex: number | undefined
  for (const message of messages) {
    const excerpts = notes.get(message)
    if (!excerpts) {
      rendered.push(message)
      continue
    }
    if (!excerpts.length) {
      pendingIndex = rendered.length
      continue
    }
    const unique = excerpts.filter(({ id }) => {
      if (seen.has(id)) return false
      seen.add(id)
      return true
    })
    if (unique.length) {
      rendered.push(unique.length === excerpts.length ? message : recallNote(unique))
    }
  }
  return { messages: rendered, seen, pendingIndex }
}

export async function recallForReply(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  agentId: Id<'agents'>,
  plan: RecallPlan,
  seen: ReadonlySet<Id<'agentMemories'>>,
  remainingTokens?: number,
  memorySearchIndex?: MemoryIndex | null,
  prefetched?: PrefetchedRecall,
) {
  const matches = prefetched && prefetched.query === plan.query
    ? await prefetched.promise
    : await search(ctx, agentId, plan.query, true, memorySearchIndex)
  const excerpts = recallExcerpts(matches.filter(({ id }) => !seen.has(id)))
  const recalled = await fitRecall(excerpts, remainingTokens)
  const saved = await ctx.runMutation(internal.memories._saveRecall, {
    execution: { ...execution, messageId: plan.replyId },
    recalled,
  })
  const unique = saved.filter(({ id }) => !seen.has(id))
  if (unique.length) return recallNote(unique)
}

async function fitRecall(excerpts: MemoryExcerpt[], remainingTokens?: number) {
  if (remainingTokens === undefined) return excerpts
  for (let count = excerpts.length; count > 0; count--) {
    const selected = excerpts.slice(0, count)
    if (await estimateMessageTokens(recallNote(selected)) <= remainingTokens) {
      return selected
    }
  }
  return []
}
