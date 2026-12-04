'use node'

import { hasPendingYield } from '@cv/core/utils/yield'
import { isScriptChild, pendingExecScript } from '@cv/core/workspace/exec'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import { resumeOperations } from '../mcp/operations/actions'
import { continueAfterStep, handoffStream } from './engineProgress'
import type { PreparedStreamStep } from './engineSetup'
import { resumeShellWaits } from './engineShellWait'
import { consumeProviderStep } from './engineStep'
import { isApprovedToolAwaitingExecution } from './lifecycleProgress'
import { isPendingSleep } from './sleep'

/** Resolves durable external waits before rebuilding provider history. */
export async function resumeToolWaits(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  windowDeadline: number,
) {
  const settled = await resumeOperations(ctx, execution, windowDeadline)
  const shell = settled
    ? await resumeShellWaits(ctx, execution, windowDeadline)
    : 'pending'
  if (shell === 'pending') {
    await handoffStream(ctx, execution)
    return false
  }
  if (shell === 'settled') return settleToolBatch(ctx, execution, true)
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
  const awaitingSleep = parts.some(isPendingSleep)
  const awaitingYield = hasPendingYield(parts) // dprint-ignore
  const pendingBatch = parts.some(pendingExecScript) || awaitingYield || awaitingSleep

  const approvedDirectCall = pendingBatch
    && parts.some(part =>
      !isScriptChild(part) && isApprovedToolAwaitingExecution(part)
    )
  if (approvedDirectCall) {
    const result = await consumeProviderStep(ctx, execution, setup,
      windowDeadline, true)
    if (result.shouldContinue === null) return 'stop'
    return (await settleToolBatch(ctx, execution, false)) ? 'reload' : 'stop'
  }

  const execStatus = await resumeExec(ctx, execution, setup, windowDeadline)
  if (execStatus !== 'ready') return execStatus
  if (!awaitingSleep && !awaitingYield) return 'ready'

  // Reload history to include tool results committed by the suspension check.
  return (await settleToolBatch(ctx, execution, awaitingSleep))
    ? 'reload'
    : 'stop'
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
      return (await settleToolBatch(ctx, execution, true)) ? 'reload' : 'stop'
    case 'none':
      return 'ready'
  }
}

async function settleToolBatch(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  recordSettledStep: boolean,
) {
  const status = await ctx.runMutation(internal.streams._suspendStep, execution)
  if (status !== 'continue') return false
  return recordSettledStep ? continueAfterStep(ctx, execution) : true
}
