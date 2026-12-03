'use node'

import { isWorkspaceFunction, pendingProgram, PROGRAM_LIMITS, type ProgramCall, type ProgramReply, type ProgramState } from '@cv/core/workspace/program'
import type { ActionCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import { postSidecar } from '../sidecar'
import type { PreparedStreamStep } from '../stream/engineSetup'
import { STEP_DEADLINE_REASON, watchForStop } from '../stream/engineWatchdog'
import { type ChildResult, runChild, unknownOutcome } from './children'
import { type CellPart, childId, type Invocation, type Journal, programJournal } from './parts'
import { savedShell } from './shell'

type Ref = { id: string; bootId: string }
type Outcome = 'none' | 'settled' | 'approval' | 'handoff'
const endpoint = '/workspace/programs/'

async function advance(
  ref: Ref,
  replies: ProgramReply[],
  signal: AbortSignal,
  parked = false,
) {
  try {
    return await postSidecar<ProgramState>(endpoint + 'advance', {
      ...ref,
      replies,
      parked,
    }, AbortSignal.any([signal, AbortSignal.timeout(10_000)]))
  } catch {
    signal.throwIfAborted()
    return { state: 'lost' } as const
  }
}

async function open(
  run: Invocation,
  journal: Journal,
  parent: CellPart,
) {
  const id = parent.cellId ?? crypto.randomUUID()
  const existing = parent.bootId
  if (existing) {
    const ref = { id, bootId: existing }
    if (parent.programInterrupted) {
      return { ref, state: { state: 'lost' } as const }
    }
    return { ref, state: await advance(ref, [], run.signal) }
  }
  const { bootId } = await postSidecar<{ bootId: string }>(
    endpoint + 'instance',
    {},
    run.signal,
  )
  const ref = { id, bootId }
  await journal.put({ ...parent, bootId, cellId: id })
  const code = (parent.input as { code: string }).code
  const names = run.setup.toolRuntime?.current.names.filter(isWorkspaceFunction)
    ?? []
  const state = await postSidecar<ProgramState>(endpoint + 'start', {
    ...ref,
    code,
    names,
  }, run.signal)
  return { state, ref }
}

async function finishInterruptedChild(
  run: Invocation,
  journal: Journal,
  child: CellPart,
) {
  if (child.state?.startsWith('output-') && !child.preliminary) return child
  const job = child.programStarted && child.type === 'tool-shell'
    ? await savedShell(run, child)
    : null
  const errorText = child.programStarted
    ? unknownOutcome
    : 'Operation cancelled before execution'
  const result = job?.terminal
    ? {
      ...child,
      state: 'output-available',
      preliminary: false,
      output: { ...job.terminal, jobNumber: job.jobNumber },
    }
    : {
      ...child,
      state: 'output-error',
      preliminary: false,
      errorText,
      ...(job && { output: { jobId: job.jobId, jobNumber: job.jobNumber } }),
    }
  await journal.put(result)
  return result
}

async function settle(
  run: Invocation,
  journal: Journal,
  parent: CellPart,
  state: Exclude<ProgramState, { state: 'running' }>,
) {
  if (state.state === 'complete') {
    await journal.put({
      ...parent,
      state: 'output-available',
      output: JSON.stringify(state.value),
    })
    return
  }
  const outcomes = []
  for (const part of journal.parts.filter(part =>
    part.programId === parent.toolCallId
  )) {
    const child = await finishInterruptedChild(run, journal, part)
    const shell = child.output as
      | { jobId?: string; status?: string }
      | undefined
    outcomes.push({
      call: child.toolCallId,
      tool: child.type,
      state: child.state,
      error: child.errorText?.slice(0, 1024),
      jobId: shell?.jobId,
      status: shell?.status,
    })
  }
  const error = state.state === 'lost'
    ? 'Workspace program interrupted by sidecar loss'
    : state.error
  await journal.put({
    ...parent,
    state: 'output-error',
    errorText: [error, JSON.stringify(outcomes)].join(' '),
  })
}

async function drive(
  run: Invocation,
  journal: Journal,
  parent: CellPart,
  ref: Ref,
  initial: ProgramState,
  deadline: number,
): Promise<Outcome> {
  const active = new Map<
    number,
    Promise<{ call: ProgramCall; result: ChildResult }>
  >()
  const abort = new AbortController()
  const childRun = {
    ...run,
    signal: AbortSignal.any([run.signal, abort.signal]),
  }
  let state = initial
  let handoff = false
  try {
    while (state.state === 'running') {
      handoff ||= Date.now() >= deadline
      const available = handoff
        ? []
        : state.calls.filter(call =>
          !active.has(call.sequence)
          && journal.byId(childId(call, parent))?.state !== 'approval-requested'
        )
      const next = available.slice(0, PROGRAM_LIMITS.concurrent - active.size)
      await journal.reserve(next)
      for (const call of next) {
        const job = runChild(childRun, journal, parent, call).then(result => ({
          call,
          result,
        }))
        // Attach a handler immediately, even while a sibling result is crossing the bridge.
        void job.catch(() => {})
        active.set(call.sequence, job)
      }
      const awaitingUser = state.calls.some(call =>
        journal.byId(childId(call, parent))?.state === 'approval-requested'
      )
      if (awaitingUser && await journal.refreshReviews()) continue
      if (!active.size) {
        if (handoff) return 'handoff'
        state = await advance(ref, [], run.signal, true)
        if (state.state === 'running') return 'approval'
        break
      }
      const settled = Promise.race(active.values())
      const nextResult = awaitingUser
        ? await Promise.race([
          settled,
          new Promise<undefined>(resolve => setTimeout(resolve, 500)),
        ])
        : await settled
      if (!nextResult) continue
      const { call, result } = nextResult
      active.delete(call.sequence)
      if (result === 'handoff') {
        handoff = true
        continue
      }
      if (result === 'approval') continue
      state = await advance(ref, [result], run.signal)
      const child = journal.byId(childId(call, parent))
      if (child?.state === 'output-denied') {
        await journal.put({ ...child, programDelivered: true })
      }
    }
  } finally {
    if (state.state === 'running' || state.state === 'lost') abort.abort()
    await Promise.allSettled(active.values())
  }
  await settle(run, journal, parent, state)
  await postSidecar(endpoint + 'cancel', ref).catch(() => {})
  return 'settled'
}

export async function resumeWorkspaceProgram(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  setup: PreparedStreamStep,
  deadline: number,
): Promise<Outcome> {
  const parent: CellPart | undefined = (setup.output.parts as CellPart[]).find(
    pendingProgram,
  )
  if (!parent?.toolCallId) return 'none'
  const controller = new AbortController()
  const stop = watchForStop(ctx, execution, controller, {
    deadlineAt: deadline + 30_000,
  })
  const run = { ctx, execution, setup, signal: controller.signal }
  const journal = programJournal(run, parent)
  try {
    const opened = await open(run, journal, parent)
    const ref = opened.ref
    return await drive(run, journal, {
      ...parent,
      bootId: ref.bootId,
      cellId: ref.id,
    }, ref, opened.state, deadline)
  } catch (cause) {
    if (controller.signal.reason === STEP_DEADLINE_REASON) return 'handoff'
    // The stream finalizer cancels the worker on stop; a replacement generation may still own it.
    throw cause
  } finally {
    stop.dispose()
  }
}
