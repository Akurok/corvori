import { SEARCH_MEMORIES_TOOL_NAME, UPDATE_MEMORY_TOOL_NAME } from '@cv/core/tool-names'

import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { MemoryChange, MemoryExcerpt } from '../../validators/memories'
import type { MemoryTurn } from '../../validators/memoryTools'
import { getProcessingSegmentRow, getSegmentRow } from '../messageContents'
import { ownsExecution } from '../stream/execution'
import type { RunningStream } from '../stream/types'
import { changeMemory } from './records'
import { active, settings } from './vectors'

function ownsMemoryTurn(
  stream: Doc<'streams'> | null,
  turn: MemoryTurn,
): stream is RunningStream {
  return ownsExecution(stream, turn)
    && stream.state.processingMessageId === turn.messageId
}

async function memoryActor(
  ctx: QueryCtx,
  execution: MemoryTurn,
  tool: string,
) {
  const stream = await ctx.db.get(execution.streamId)
  if (!ownsMemoryTurn(stream, execution)) {
    error('Turn is no longer active', 409)
  }

  const agent = await ctx.db.get(stream.agentId)
  if (!agent?.tools?.includes(tool) || !active(await settings(ctx))) {
    error('Agent memory access is disabled', 403)
  }

  return stream
}

export async function searchAgent(
  ctx: QueryCtx,
  execution: MemoryTurn,
) {
  return (await memoryActor(ctx, execution, SEARCH_MEMORIES_TOOL_NAME)).agentId
}

export async function toolChange(
  ctx: MutationCtx,
  execution: MemoryTurn,
  callId: string,
  change: MemoryChange,
) {
  const stream = await memoryActor(ctx, execution, UPDATE_MEMORY_TOOL_NAME)
  const row = await getProcessingSegmentRow(ctx, stream)
  if (!row) error('Turn is unavailable', 409)

  const first = row.segmentIndex === 0
    ? row
    : await getSegmentRow(ctx, execution.messageId, row.version, 0)
  if (!first) error('Turn is unavailable', 409)

  const receipts = first.memoryWrites ?? []
  const previous = receipts.find(entry => entry.callId === callId)
  if (previous) return previous.id

  const { id, previousText } = await changeMemory(ctx, stream.agentId, change)
  if (previousText !== undefined) {
    const snapshots = row.memorySnapshots ?? []
    await ctx.db.patch(row._id, {
      memorySnapshots: [...snapshots, { callId, text: previousText }],
      transcriptSizeBytes: undefined,
    })
  }
  await ctx.db.patch(first._id, { memoryWrites: [...receipts, { callId, id }] })

  return id
}

export async function saveRecall(
  ctx: MutationCtx,
  execution: MemoryTurn,
  recalled: MemoryExcerpt[],
) {
  const stream = await ctx.db.get(execution.streamId)
  if (!ownsMemoryTurn(stream, execution)) return []
  if (!(await ctx.db.get(stream.agentId))?.memoriesEnabled) return []

  const message = await ctx.db.get(stream.state.processingMessageId)
  const row = await getProcessingSegmentRow(ctx, stream)
  if (!message || !row) return []

  if (message.metadata?.recalledMemories) {
    return message.metadata.recalledMemories
  }

  if (!active(await settings(ctx))) return []
  const records = await Promise.all(recalled.map(hit => ctx.db.get(hit.id)))
  const current = recalled.filter((hit, index) => {
    const record = records[index]
    return record?.agentId === stream.agentId
      && record.revision === hit.revision
  })
  const recall = { recalledMemories: current, replayRecalledMemories: true } as const

  await ctx.db.patch(row._id, {
    metadata: { ...row.metadata, ...recall },
  })
  await ctx.db.patch(message._id, {
    metadata: { ...message.metadata, ...recall },
  })

  return current
}
