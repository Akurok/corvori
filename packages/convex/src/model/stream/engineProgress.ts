'use node'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import type { StreamCommand, StreamExecutionArgs } from '../../validators/streams'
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
    providerRequestId: setup.cacheDiagnostics?.requestId(),
    titleText,
  })

  if (await handoffPendingWaits(ctx, execution)) return false
  // Honor a soft stop here before starting another step.
  if (shouldContinue && (await honorSoftStop(ctx, execution))) return false
  if (!(await settleProviderStep(ctx, execution, result))) return false

  if (shouldContinue) return continueAfterStep(ctx, execution)
  await completeStream(ctx, execution, command)
  return false
}

async function handoffPendingWaits(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
) {
  const pendingMcp = await ctx.runQuery(internal.mcpOperations._pending,
    execution)
  const hasPendingWaits = pendingMcp.length > 0
    || await ctx.runQuery(internal.shellJobs._pendingWaits, execution)
  if (!hasPendingWaits) return false

  await handoffStream(ctx, execution)
  return true
}

async function settleProviderStep(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  result: ProviderStepResult,
) {
  const needsSuspension = result.awaitingApproval || result.awaitingQuestions
    || result.awaitingTasks || result.awaitingYield || result.awaitingSleep
  if (!needsSuspension) return true

  const status = await ctx.runMutation(internal.streams._suspendStep, execution)
  return status === 'continue'
}

async function completeStream(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  command: StreamCommand,
) {
  await recordStep(ctx, execution, false)
  if (command.kind !== 'compact' || !command.thresholdResume) {
    const { finishStreamChanges } = await import('../changes/actions')
    await finishStreamChanges(ctx, execution)
  }
  await ctx.runMutation(internal.streams._complete, execution)
}

export async function honorSoftStop(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
) {
  const state = await ctx.runQuery(internal.streams._getStopState, execution)
  if (state === 'active') return false
  if (state === 'requested') {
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

/** Gives mode notes and reminders a chance to interrupt after settled tool work. */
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
