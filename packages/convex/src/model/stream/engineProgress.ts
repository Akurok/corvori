'use node'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import type { StreamCommand, StreamExecutionArgs } from '../../validators/streams'
import { saveSessionLog, type SessionRequestLog, uploadSessionLog } from './engineLog'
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
  const needsSuspension = result.awaitingApproval
    || result.awaitingQuestions
    || result.awaitingTasks
    || result.awaitingYield
    || result.awaitingSleep
  const finishesChanges = setup.hasChangeSet?.() !== false
    && (command.kind !== 'compact' || !command.thresholdResume)
  const completeImmediately = !needsSuspension && !finishesChanges
  const logStorageId = !shouldContinue && !needsSuspension
    ? await uploadSessionLog(ctx, setup.requestLog)
    : undefined

  let outcome
  try {
    outcome = await ctx.runMutation(internal.streams._finishStep, {
      ...execution,
      duration: hasOutput.duration,
      toolErrors: hasOutput.toolErrors,
      warnings: hasOutput.warnings,
      usage,
      titleText,
      truncated: result.truncated,
      shouldContinue,
      // Entering Plan mode can redirect this turn. Exiting never starts more work.
      checkModeChange: !setup.planMode && Boolean(setup.toolRuntime),
      needsSuspension,
      completeImmediately,
      logStorageId,
    })
  } catch (error) {
    if (logStorageId) await ctx.storage.delete(logStorageId).catch(() => {})
    throw error
  }

  switch (outcome.status) {
    case 'continue':
      return true
    case 'stopped':
    case 'completed':
      return false
    case 'handoff':
      await saveSessionLog(ctx, execution, setup.requestLog)
      await handoffStream(ctx, execution)
      return false
    case 'soft_stop':
      await saveSessionLog(ctx, execution, setup.requestLog)
      await ctx.runMutation(internal.streams._honorSoftStop, execution)
      return false
    case 'complete_changes': {
      const { finishStreamChanges } = await import('../changes/actions')
      await finishStreamChanges(ctx, execution)
      await ctx.runMutation(internal.streams._complete, execution)
      return false
    }
    case 'suspend': {
      if (!(await settleProviderStep(ctx, execution, result, setup))) {
        return false
      }
      if (outcome.needsAnotherStep) return continueAfterStep(ctx, execution)
      await saveSessionLog(ctx, execution, setup.requestLog)
      await completeStream(ctx, execution, command, setup.hasChangeSet?.())
      return false
    }
  }
}

/** Checks whether an invoke or retry request still reflects the current mode. */
export async function stepModeChanged(ctx: ActionCtx, setup: PreparedStreamStep) {
  if (!setup.toolRuntime) return false
  const mode = await ctx.runQuery(internal.sessions._getMode, {
    sessionId: setup.stream.sessionId,
  })
  return setup.planMode !== (mode === 'plan')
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
