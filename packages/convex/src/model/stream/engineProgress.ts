'use node'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import type { StreamCommand, StreamExecutionArgs } from '../../validators/streams'
import { saveSessionLog, type SessionRequestLog } from './engineLog'
import type { PreparedStreamStep } from './engineSetup'
import type { consumeProviderStep } from './engineStep'

type ProviderStepResult = Extract<
  Awaited<ReturnType<typeof consumeProviderStep>>,
  { shouldContinue: boolean }
>

/** Commits the provider result and decides whether another step can start. */
export async function finishProviderStep(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  command: StreamCommand,
  setup: PreparedStreamStep,
  result: ProviderStepResult,
) {
  const { hasOutput, usage, titleText, shouldContinue } = result
  await ctx.runMutation(internal.streams._saveMeta, {
    ...execution,
    duration: hasOutput.duration,
    toolErrors: hasOutput.toolErrors,
    warnings: hasOutput.warnings,
    usage,
    titleText,
  })

  if (await handoffPendingWaits(ctx, execution, setup.requestLog)) return false
  // Entering Plan mode can redirect this turn. Exiting never starts more work.
  const needsAnotherStep = shouldContinue
    || (!setup.planMode && (await stepModeChanged(ctx, setup)))
  if (
    needsAnotherStep
    && (await honorSoftStop(ctx, execution, setup.requestLog))
  ) {
    return false
  }
  if (!(await settleProviderStep(ctx, execution, result, setup))) {
    return false
  }

  if (needsAnotherStep) return continueAfterStep(ctx, execution)
  await saveSessionLog(ctx, execution, setup.requestLog)
  await completeStream(ctx, execution, command, setup.hasChangeSet?.())
  return false
}

/** Checks whether an invoke or retry request still reflects the current mode. */
export async function stepModeChanged(ctx: ActionCtx, setup: PreparedStreamStep) {
  if (!setup.toolRuntime) return false
  const mode = await ctx.runQuery(internal.sessions._getMode, {
    sessionId: setup.stream.sessionId,
  })
  return setup.planMode !== (mode === 'plan')
}

async function handoffPendingWaits(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  requestLog: SessionRequestLog,
) {
  const [pendingMcp, pendingShell] = await Promise.all([
    ctx.runQuery(internal.mcpOperations._pending, execution),
    ctx.runQuery(internal.shellJobs._pendingWaits, execution),
  ])
  if (pendingMcp.length === 0 && !pendingShell) return false

  await saveSessionLog(ctx, execution, requestLog)
  await handoffStream(ctx, execution)
  return true
}

async function settleProviderStep(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  result: ProviderStepResult,
  setup: PreparedStreamStep,
) {
  const needsSuspension = result.awaitingApproval
    || result.awaitingQuestions
    || result.awaitingTasks
    || result.awaitingYield
    || result.awaitingSleep
  if (!needsSuspension) return true

  if (
    result.awaitingTasks
    && setup.ensureChangesPrepared
    && !(await setup.ensureChangesPrepared())
  ) {
    return false
  }

  await saveSessionLog(ctx, execution, setup.requestLog)
  const status = await ctx.runMutation(internal.streams._suspendStep, execution)
  return status === 'continue'
}

export async function completeStream(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  command: StreamCommand,
  hasChangeSet?: boolean,
) {
  await recordStep(ctx, execution, false)
  if (
    hasChangeSet !== false
    && (command.kind !== 'compact' || !command.thresholdResume)
  ) {
    const { finishStreamChanges } = await import('../changes/actions')
    await finishStreamChanges(ctx, execution)
  }
  await ctx.runMutation(internal.streams._complete, execution)
}

export async function honorSoftStop(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  requestLog?: SessionRequestLog,
) {
  const state = await ctx.runQuery(internal.streams._getStopState, execution)
  if (state === 'active') return false
  if (state === 'requested') {
    if (requestLog) await saveSessionLog(ctx, execution, requestLog)
    await ctx.runMutation(internal.streams._honorSoftStop, execution)
  }
  return true
}

export async function handoffStream(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
) {
  await ctx.runMutation(internal.streams._handoff, execution)
}

/** Advances the turn after a settled step and consumes any pending interjections. */
export async function continueAfterStep(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
) {
  await recordStep(ctx, execution, true)
  return ctx.runMutation(internal.streams._continue, execution)
}

function recordStep(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  interruptible: boolean,
) {
  return ctx.runMutation(internal.streams._recordStep, {
    ...execution,
    interruptible,
  })
}
