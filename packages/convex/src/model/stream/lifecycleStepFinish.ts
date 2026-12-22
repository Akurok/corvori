import type { MutationCtx } from '../../_generated/server'
import type { FinishStreamStepArgs } from '../../validators/streams'
import { getProcessingSegmentRow } from '../messageContents'
import { getMode } from '../session/sessions'
import { _patchSessionLog } from '../session/sessionWorkspace'
import { hasPendingShellWait } from '../shell/waits'
import { ownsExecution } from './execution'
import { saveStepMeta } from './lifecycleMeta'
import { _continue, _recordStep } from './lifecycleProgress'
import { completeStream, failStream } from './lifecycleTerminal'

export type FinishStepOutcome =
  | { status: 'stopped' }
  | { status: 'handoff' }
  | { status: 'soft_stop' }
  | { status: 'suspend'; needsAnotherStep: boolean }
  | { status: 'continue' }
  | { status: 'completed' }
  | { status: 'complete_changes' }

/**
 * Commits step metadata and transitions the stream in a single transaction,
 * avoiding a multi-RPC waterfall between provider steps.
 */
export async function _finishStep(
  ctx: MutationCtx,
  args: FinishStreamStepArgs,
): Promise<FinishStepOutcome> {
  const {
    streamId,
    generation,
    shouldContinue,
    checkModeChange,
    needsSuspension,
    completeImmediately,
    logStorageId,
  } = args
  const execution = { streamId, generation }
  const stream = await ctx.db.get(streamId)
  if (!ownsExecution(stream, execution)) {
    if (logStorageId) await ctx.storage.delete(logStorageId)
    return { status: 'stopped' }
  }

  await saveStepMeta(ctx, stream, args)
  if (logStorageId) {
    await _patchSessionLog(ctx, {
      sessionId: stream.sessionId,
      storageId: logStorageId,
    })
  }

  const [pendingMcp, outputRow, mode] = await Promise.all([
    ctx.db
      .query('mcpOperations')
      .withIndex('by_streamId_delivered',
        (q) => q.eq('streamId', streamId).eq('delivered', false))
      .first(),
    getProcessingSegmentRow(ctx, stream),
    !shouldContinue && checkModeChange ? getMode(ctx, stream.sessionId) : null,
  ])

  if (pendingMcp || hasPendingShellWait(outputRow)) {
    return { status: 'handoff' }
  }

  const needsAnotherStep = shouldContinue || (checkModeChange && mode === 'plan')
  if ((needsAnotherStep || args.truncated) && stream.stopAt) {
    return { status: 'soft_stop' }
  }

  if (needsSuspension) {
    return { status: 'suspend', needsAnotherStep }
  }

  if (needsAnotherStep) {
    await _recordStep(ctx, { ...execution, interruptible: true })
    const continued = await _continue(ctx, execution)
    return { status: continued ? 'continue' : 'stopped' }
  }

  if (args.truncated) {
    await failStream(ctx, stream,
      'The model reached its context or output token limit before finishing. '
        + 'Shorten the conversation or increase the token limit and try again.')
    return { status: 'stopped' }
  }

  await _recordStep(ctx, { ...execution, interruptible: false })
  if (!completeImmediately) {
    return { status: 'complete_changes' }
  }

  const latest = await ctx.db.get(streamId)
  if (ownsExecution(latest, execution)) {
    await completeStream(ctx, latest)
  }
  return { status: 'completed' }
}
