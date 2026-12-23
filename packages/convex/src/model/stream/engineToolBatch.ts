'use node'

import { isPlanPresentationPart } from '@cv/core/utils/presented-plan'
import { hasPendingYield } from '@cv/core/utils/yield'
import { isScriptChild } from '@cv/core/workspace/exec'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import type { StreamCommand, StreamExecutionArgs } from '../../validators/streams'
import { resumeOperations } from '../mcp/operations/actions'
import { completeStream, continueAfterStep, handoffStream } from './engineProgress'
import type { PreparedStreamStep } from './engineSetup'
import { resumeShellWaits } from './engineShellWait'
import { consumeProviderStep } from './engineStep'
import { isApprovedToolAwaitingExecution } from './lifecycleProgress'
import { isPendingSleep } from './sleep'

type PendingToolWaits = {
  hasPendingMcp?: boolean
  hasPendingShellWaits?: boolean
}

/** Resolves durable external waits before rebuilding provider history. */
export async function resumeToolWaits(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  windowDeadline: number,
  command: StreamCommand,
  pending: PendingToolWaits = { hasPendingMcp: true, hasPendingShellWaits: true },
) {
  const settled = pending.hasPendingMcp
    ? await resumeOperations(ctx, execution, windowDeadline)
    : true
  const shell = !settled
    ? 'pending'
    : pending.hasPendingShellWaits
    ? await resumeShellWaits(ctx, execution, windowDeadline)
    : 'none'
  if (shell === 'pending') {
    await handoffStream(ctx, execution)
    return false
  }
  if (shell === 'settled') {
    return (await settleToolBatch(ctx, execution, command, true)) === 'reload'
  }
  return true
}

type BatchStatus = 'ready' | 'reload' | 'stop'

/** Settles saved approvals and scripts before making another provider request. */
export async function resumeToolBatch(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  setup: PreparedStreamStep,
  windowDeadline: number,
): Promise<BatchStatus> {
  const parts = setup.output.parts
  const { command } = setup.stream
  const awaitingSleep = parts.some(isPendingSleep)
  const awaitingYield = hasPendingYield(parts) // dprint-ignore

  // Give queued compaction a boundary between approval settlement and dispatch.
  const approvedDirectCall = parts.some(part =>
    !isScriptChild(part) && isApprovedToolAwaitingExecution(part)
  )
  if (approvedDirectCall) {
    const result = await consumeProviderStep(ctx, execution, setup, windowDeadline, true)
    if (result.shouldContinue === null) return 'stop'
    return settleToolBatch(ctx, execution, command, false, setup.hasChangeSet?.())
  }

  const execStatus = await resumeExec(ctx, execution, setup, windowDeadline)
  if (execStatus !== 'ready') return execStatus
  if (awaitingSleep || awaitingYield) {
    return settleToolBatch(
      ctx,
      execution,
      command,
      awaitingSleep,
      setup.hasChangeSet?.(),
    )
  }
  // Recover if an earlier action saved the exec result before ending the turn.
  if (parts.some(isPlanPresentationPart)) {
    const status = await settleToolBatch(
      ctx,
      execution,
      command,
      false,
      setup.hasChangeSet?.(),
    )
    if (status === 'stop') return status
  }
  return 'ready'
}

async function resumeExec(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  setup: PreparedStreamStep,
  windowDeadline: number,
): Promise<BatchStatus> {
  const { resumeExecScript } = await import('../workspaceExec/engine')
  const outcome = await resumeExecScript(ctx, execution, setup, windowDeadline)
  switch (outcome) {
    case 'handoff':
      await handoffStream(ctx, execution)
      return 'stop'
    case 'blocked': {
      const status = await ctx.runMutation(internal.streams._suspendStep, {
        ...execution,
        execBlocked: true,
      })
      return status === 'continue' ? 'reload' : 'stop'
    }
    case 'settled':
      return settleToolBatch(
        ctx,
        execution,
        setup.stream.command,
        true,
        setup.hasChangeSet?.(),
      )
    case 'none':
      return 'ready'
  }
}

async function settleToolBatch(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  command: StreamCommand,
  recordSettledStep: boolean,
  hasChangeSet?: boolean,
): Promise<'reload' | 'stop'> {
  const status = await ctx.runMutation(internal.streams._suspendStep, {
    ...execution,
    finishPlanReview: true,
  })
  if (status === 'plan-ready') {
    await completeStream(ctx, execution, command, hasChangeSet)
  }
  if (status !== 'continue') return 'stop'
  if (recordSettledStep && !(await continueAfterStep(ctx, execution))) return 'stop'
  return 'reload'
}
