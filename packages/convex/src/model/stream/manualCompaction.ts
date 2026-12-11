import type { MutationCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import { readQueuedCompaction, removeQueuedCompactions } from '../chat/compactionQueue'
import { ownsExecution } from './execution'
import { isHistoricalTurn } from './historyBoundary'
import { completeStream } from './lifecycleTerminal'
import { honorSoftStop } from './stop'
import { compactionSnapshot, settledCompactionOutput, startStepCompaction } from './thresholdCompaction'
import type { RunningStream } from './types'

/** Rechecks queued compaction after deferred tools settle or on a fresh claim. */
export async function _startManualCompaction(
  ctx: MutationCtx,
  execution: StreamExecutionArgs,
) {
  const stream = await ctx.db.get(execution.streamId)
  if (!ownsExecution(stream, execution)) return true
  return startQueuedStepCompaction(ctx, stream)
}

/** Returns true when the current action must yield before another model call. */
export async function startQueuedStepCompaction(
  ctx: MutationCtx,
  stream: RunningStream,
) {
  if (stream.command.kind === 'compact') return false
  const { queue, entry: manual } = await readQueuedCompaction(ctx,
    stream.sessionId)
  if (!manual) return false
  if (await honorSoftStop(ctx, stream)) return true

  const output = await settledCompactionOutput(ctx, stream)
  if (!output) return false
  if (isHistoricalTurn(stream.command)) {
    if (!output.hasOutput) return false
    // Historical turns keep a fixed context and cannot continue from a new summary.
    await completeStream(ctx, stream)
    return true
  }
  if (stream.command.kind !== 'invoke') return false

  const snapshot = await compactionSnapshot(ctx, stream, output)
  if (!snapshot) return false
  await removeQueuedCompactions(ctx, stream.sessionId, queue, manual)
  await startStepCompaction(ctx, stream, snapshot, stream.command.mode, manual)
  return true
}
