'use node'

import * as ToolNames from '@cv/core/tool-names'
import { isProgramDiscoveryTool, isProgramTool, pendingProgram, PROGRAM_LIMITS, type ProgramCall, type ProgramRef, type ProgramReply, type ProgramState } from '@cv/core/workspace/program'
import type { ActionCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import { postSidecar } from '../sidecar'
import type { PreparedStreamStep } from '../stream/engineSetup'
import { STEP_DEADLINE_REASON, watchForStop } from '../stream/engineWatchdog'
import { isPendingSleep, nextSleepDeadline } from '../stream/sleep'
import { type ChildResult, discoverTools, runChild, unknownOutcome } from './children'
import { type CellPart, childId, type Invocation, type Journal, programJournal } from './parts'
import { loadProgramResult, saveProgramResult } from './resultTransfer'
import { savedShell } from './shell'

type Outcome = 'none' | 'settled' | 'blocked' | 'handoff'
const endpoint = '/workspace/programs/'

async function advance(
  ref: ProgramRef,
  replies: ProgramReply[],
  signal: AbortSignal,
  parked = false,
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await postSidecar<ProgramState>(endpoint + 'advance', {
        ...ref,
        replies,
        parked,
      }, AbortSignal.any([signal, AbortSignal.timeout(10_000)]))
    } catch {
      signal.throwIfAborted()
    }
  }
  return { state: 'lost' } as const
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
  const state = await postSidecar<ProgramState>(endpoint + 'start', {
    ...ref,
    code,
  }, run.signal)
  return { state, ref }
}

async function finishInterruptedChild(
  run: Invocation,
  journal: Journal,
  child: CellPart,
) {
  if (child.state?.startsWith('output-') && !child.preliminary) return child
  if (child.programWaitingForInput) return child
  const job = child.programStarted && child.type === 'tool-shell'
    ? await savedShell(run, child)
    : null
  const errorText = child.sleepUntil !== undefined
    ? 'Sleep interrupted before the program resumed'
    : child.programStarted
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
  ref: ProgramRef,
) {
  if (state.state === 'complete') {
    if (state.result) {
      if (!await saveProgramResult(run, ref, parent.toolCallId!, state.result)) {
        throw new Error('Workspace turn ended')
      }
      return
    }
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
      wakeAt: child.sleepUntil,
    })
  }
  const error = state.state === 'lost'
    ? 'Execution interrupted by server loss; full result unavailable. '
      + 'Completed tools may already have run.'
    : state.error
  await journal.put({
    ...parent,
    state: 'output-error',
    errorText: [error, JSON.stringify(outcomes)].join(' '),
  })
}

function guestOnlyCall(call: ProgramCall) {
  return call.loadResult !== undefined || isProgramTool(call.name)
    || call.name === ToolNames.DISPATCH_ERROR_TOOL
}

function dispatchGuestCall(run: Invocation, call: ProgramCall) {
  if (call.loadResult) return loadProgramResult(run, call)
  return isProgramDiscoveryTool(call.name)
    ? discoverTools(run, call)
    : Promise.resolve({
      sequence: call.sequence,
      error: 'Tool is not callable inside execute',
    })
}

function waitingForUser(journal: Journal, parent: CellPart, call: ProgramCall) {
  const part = journal.byId(childId(call, parent))
  return part?.state === 'approval-requested'
    || (part?.state === 'input-available' && part.programWaitingForInput)
}

function waitingForTimer(
  journal: Journal,
  parent: CellPart,
  call: ProgramCall,
  now: number,
) {
  const part = journal.byId(childId(call, parent))
  return isPendingSleep(part) && (part.sleepUntil ?? 0) > now
}

async function raceWithTick<T>(jobs: Iterable<Promise<T>>, delay: number) {
  if (!Number.isFinite(delay)) return Promise.race(jobs)
  let cancelTick = () => {}
  const tick = new Promise<undefined>(resolve => {
    const timer = setTimeout(resolve, delay)
    cancelTick = () => clearTimeout(timer)
  })
  try {
    return await Promise.race([...jobs, tick])
  } finally {
    cancelTick()
  }
}

async function drive(
  run: Invocation,
  journal: Journal,
  parent: CellPart,
  ref: ProgramRef,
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
      const now = Date.now()
      const available = handoff
        ? []
        : state.calls.filter(call =>
          !active.has(call.sequence)
          && !waitingForUser(journal, parent, call)
          && !waitingForTimer(journal, parent, call, now)
        )
      const next = available.slice(0, PROGRAM_LIMITS.concurrent - active.size)

      await journal.reserve(next.filter(call => !guestOnlyCall(call)))

      for (const call of next) {
        const dispatch = guestOnlyCall(call)
          ? dispatchGuestCall(childRun, call)
          : runChild(childRun, journal, parent, call)
        const job = dispatch.then(result => ({
          call,
          result,
        }))
        // Attach a handler immediately, even while a sibling result is crossing the bridge.
        void job.catch(() => {})
        active.set(call.sequence, job)
      }

      const awaitingUser = state.calls.some(call =>
        waitingForUser(journal, parent, call)
      )
      if (awaitingUser && await journal.refreshReviews()) continue

      if (!active.size) {
        if (handoff) return 'handoff'
        state = await advance(ref, [], run.signal, true)
        if (state.state === 'running') return 'blocked'
        break
      }

      const nextTimer = !handoff && active.size < PROGRAM_LIMITS.concurrent
        ? nextSleepDeadline(state.calls
          .filter(call => waitingForTimer(journal, parent, call, now))
          .map(call => journal.byId(childId(call, parent))))
        : undefined
      const delay = Math.min(awaitingUser ? 500 : Infinity,
        nextTimer === undefined ? Infinity : nextTimer - Date.now())
      const nextResult = await raceWithTick(active.values(), delay)
      if (!nextResult) continue

      const { call, result } = nextResult
      active.delete(call.sequence)
      if (result === 'handoff') {
        handoff = true
        continue
      }
      if (result === 'approval' || result === 'input' || result === 'sleep') {
        continue
      }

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
  await settle(run, journal, parent, state, ref)
  await postSidecar(endpoint + 'cancel', ref, AbortSignal.timeout(10_000))
    .catch(() => {})
  return 'settled'
}

export async function resumeWorkspaceProgram(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  setup: PreparedStreamStep,
  deadline: number,
): Promise<Outcome> {
  const parent: CellPart | undefined = (setup.output.parts as CellPart[])
    .find(pendingProgram)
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
