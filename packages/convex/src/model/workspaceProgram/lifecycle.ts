import { hasPendingQuestions } from '@cv/core/utils/ask'
import { pendingProgram } from '@cv/core/workspace/program'
import * as ToolNames from '@cv/core/tool-names'
import { internal } from '../../_generated/api'
import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import { getProcessingSegmentRow, patchSegmentParts } from '../messageContents'
import { settleRequest } from '../notifications/requests'
import { scheduleStream } from '../stream/execution'

export function programRefs(parts: readonly unknown[]) {
  return parts.flatMap(part => {
    const cell = part as { type?: string; cellId?: string; bootId?: string }
    return cell?.type === ToolNames.PROGRAM_PART && cell.bootId && cell.cellId
      ? [{
        id: cell.cellId,
        bootId: cell.bootId,
      }]
      : []
  })
}

export async function parkedCells(ctx: QueryCtx, args: StreamExecutionArgs) {
  const stream = await ctx.db.get(args.streamId)
  if (
    stream?.generation !== args.generation
    || (stream.state.phase !== 'awaiting_approval'
      && stream.state.phase !== 'awaiting_input'
      && stream.state.phase !== 'awaiting_sleep')
  ) return []
  const row = await getProcessingSegmentRow(ctx, stream)
  return row ? programRefs(row.parts.filter(pendingProgram)) : []
}

export async function checkAgain(
  ctx: MutationCtx,
  args: StreamExecutionArgs,
  lost: boolean,
) {
  if (!(await parkedCells(ctx, args)).length) return

  if (!lost) return void await scheduleProbe(ctx, args)
  const stream = await ctx.db.get(args.streamId)
  const row = stream && await getProcessingSegmentRow(ctx, stream)
  if (!row || !stream?.state.processingMessageId) return

  const lostApprovals = new Set<string>()
  for (const item of row.parts) {
    const part = item as {
      programId?: string
      toolCallId?: string
      state?: string
    }
    if (
      part.programId && part.toolCallId && part.state === 'approval-requested'
    ) {
      lostApprovals.add(part.toolCallId)
      await settleRequest(ctx, {
        streamId: args.streamId,
        messageId: row.messageId,
        contentId: row._id,
        toolCallId: part.toolCallId,
      }, 'unavailable')
    }
  }
  const parts = row.parts.map(part => {
    if (pendingProgram(part) && part.cellId) {
      return { ...part, programInterrupted: true }
    }
    if (!lostApprovals.has(part?.toolCallId)) return part
    return {
      ...part,
      state: 'output-error',
      errorText: 'Workspace program interrupted before approval',
    }
  })
  await patchSegmentParts(ctx, stream.state.processingMessageId, row, parts)
  await ctx.db.patch(stream._id, { programApprovalPending: undefined })
  if (!hasPendingQuestions(parts)) {
    await scheduleStream(ctx, args.streamId, { resetAttempt: true })
  }
}

export function scheduleProbe(ctx: MutationCtx, args: StreamExecutionArgs) {
  return ctx.scheduler.runAfter(45_000, internal.actions.streams._probePrograms,
    args)
}

export async function releaseCells(ctx: MutationCtx, stream: Doc<'streams'>) {
  if (!stream.state.processingMessageId) return
  const row = await getProcessingSegmentRow(ctx, stream)
  if (!row) return
  for (const ref of programRefs(row.parts)) {
    await ctx.scheduler.runAfter(0, internal.actions.streams._releaseProgram,
      ref)
  }
}
