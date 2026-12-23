'use node'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import { sanitizeChatError } from '../../errors'
import type { StreamCommand, StreamExecutionArgs } from '../../validators/streams'
import { waitForPendingHistory } from '../promptEvaluation/historyWait'
import { createMcpDefinitionCache } from '../tool/mcpDefinition'
import { compactBeforeDispatch } from './engineCompaction'
import { saveSessionLog } from './engineLog'
import { finishProviderStep, handoffStream, honorSoftStop } from './engineProgress'
import { prepare, type PreparedStreamStep } from './engineSetup'
import { consumeProviderStep, ProviderStreamFailure } from './engineStep'
import { resumeToolBatch, resumeToolWaits } from './engineToolBatch'
import type { ChangesTracker } from './engineTools'
import type { ProviderHistorySnapshot } from './historySnapshot'
import { getAutoCompactRetryDelay, getProviderRetryDelay, mediaRetryReason } from './retry'
import type { StreamContext } from './types'

// Max steps before the turn is handed off to a new action
const MAX_STEPS = 50

// One engine invocation must stay well below the platform's Node action timeout
// (NODE_ACTION_USER_TIMEOUT_SECS, default 600s). An externally killed action
// cannot checkpoint anything and the turn hangs until the lease expires. The
// deadline is enforced between steps and, within the grace period, against the
// in-flight step itself (see watchForStop).
const STREAM_WINDOW_MS = 5 * 60 * 1000

type StreamRun = {
  command: StreamCommand
  windowDeadline: number
  attempt: number
  hasGeneratedOutput: boolean
  lastSetup: PreparedStreamStep | null
}

export async function _stream(ctx: ActionCtx, execution: StreamExecutionArgs) {
  const claimed = await ctx.runMutation(internal.streams._claim, execution)
  if (!claimed) return

  const run: StreamRun = {
    command: claimed.command,
    windowDeadline: Date.now() + STREAM_WINDOW_MS,
    attempt: claimed.attempt,
    hasGeneratedOutput: false,
    lastSetup: null,
  }
  try {
    await runStreamSteps(ctx, execution, run)
  } catch (error) {
    await recoverStreamFailure(ctx, execution, run, error)
  }
}

async function runStreamSteps(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  run: StreamRun,
) {
  const history: ProviderHistorySnapshot = {}
  const changes: ChangesTracker = {}
  const mcpDefinitions = createMcpDefinitionCache()
  const { windowDeadline, command } = run
  for (let step = 0; step < MAX_STEPS; step++) {
    const preflight = await readyForStep(ctx, execution, run)
    if (!preflight.ready) return

    const setup = await prepare(
      ctx,
      execution,
      history,
      windowDeadline,
      preflight.context,
      changes,
      mcpDefinitions,
    )
    if (!setup) return
    run.lastSetup = setup

    const batch = await resumeToolBatch(ctx, execution, setup, windowDeadline)
    if (batch === 'stop') return
    if (batch === 'reload') continue
    if (await compactBeforeDispatch(ctx, execution, setup)) return
    if (setup.modeChanged) continue

    const result = await consumeProviderStep(ctx, execution, setup, windowDeadline)
    if (result.shouldContinue === null) return
    run.hasGeneratedOutput ||= result.hasOutput.value

    if (!(await finishProviderStep(ctx, execution, command, setup, result))) {
      return
    }
    run.attempt = 0
  }

  if (run.lastSetup) {
    await saveSessionLog(ctx, execution, run.lastSetup.requestLog)
  }
  await handoffStream(ctx, execution)
}

type StepReadiness = { ready: false } | { ready: true; context?: StreamContext }

async function readyForStep(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  { command, windowDeadline, lastSetup }: StreamRun,
): Promise<StepReadiness> {
  if (Date.now() >= windowDeadline) {
    if (lastSetup) await saveSessionLog(ctx, execution, lastSetup.requestLog)
    await handoffStream(ctx, execution)
    return { ready: false }
  }

  const preflight = await ctx.runQuery(
    internal.streams._getStepPreflight,
    execution,
  )
  switch (preflight.status) {
    case 'stopped':
      return { ready: false }
    case 'stop_requested':
      if (lastSetup) await saveSessionLog(ctx, execution, lastSetup.requestLog)
      await ctx.runMutation(internal.streams._honorSoftStop, execution)
      return { ready: false }
    case 'waits': {
      const resumed = await resumeToolWaits(
        ctx,
        execution,
        windowDeadline,
        command,
        preflight,
      )
      if (!resumed) return { ready: false }
      const ready = await waitForPendingHistory(ctx, execution, windowDeadline)
      return { ready }
    }
    case 'pending_history': {
      const ready = await waitForPendingHistory(
        ctx,
        execution,
        windowDeadline,
        preflight.history,
      )
      return { ready }
    }
    case 'ready':
      return { ready: true, context: preflight.context }
  }
}

async function recoverStreamFailure(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  run: StreamRun,
  cause: unknown,
) {
  // Preserve the completed part of the step if a soft stop was requested.
  if (await honorSoftStop(ctx, execution)) return

  const failure = cause instanceof ProviderStreamFailure ? cause : undefined
  if (failure?.deadlineHit) {
    await handoffStream(ctx, execution)
    return
  }

  const error = failure ? failure.error : cause
  const hasOutput = failure
    ? failure.hasOutput && !failure.hasReplayableToolOutput
    : run.hasGeneratedOutput
  if (
    await retryWithoutMedia(ctx, execution, run.lastSetup, hasOutput, error)
  ) {
    return
  }

  const retryOptions = {
    error,
    retryAttempt: run.attempt + 1,
    hasOutput,
    aborted: failure?.aborted ?? false,
  }
  const delay = run.command.kind === 'compact' && run.command.autoCompact
    ? getAutoCompactRetryDelay(retryOptions)
    : getProviderRetryDelay(retryOptions)
  const formatError = failure ? run.lastSetup?.resolved.formatError : undefined
  const message = (formatError ?? sanitizeChatError)(error)
  await scheduleRetryOrFail(ctx, execution, message, delay)
}

async function scheduleRetryOrFail(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  message: string,
  delay: number | null,
) {
  if (delay !== null) {
    await ctx.runMutation(internal.streams._scheduleRetry, {
      ...execution,
      retryAt: Date.now() + delay,
      retryError: message,
    })
    return
  }
  await ctx.runMutation(internal.streams._fail, {
    ...execution,
    message,
  })
}

/** Retries a rejected media payload once with its active media omitted. */
async function retryWithoutMedia(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  setup: PreparedStreamStep | null,
  stepHasOutput: boolean,
  error: unknown,
) {
  if (!setup) return false
  const reason = mediaRetryReason({
    error,
    stepHasOutput,
    omitActiveMedia: setup.stream.omitActiveMedia,
  })
  if (!reason) return false

  const hasActiveMedia = setup.hasActiveMedia
    || (await ctx.runQuery(internal.streams._hasActiveMedia, execution))
  if (!hasActiveMedia) return false

  await ctx.runMutation(internal.streams._omitActiveMedia, execution)
  await ctx.runMutation(internal.streams._scheduleRetry, {
    ...execution,
    retryAt: Date.now(),
    retryError: reason,
  })

  return true
}
