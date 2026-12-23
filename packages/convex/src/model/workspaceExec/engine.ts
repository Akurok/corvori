'use node'

import * as ToolNames from '@cv/core/tool-names'
import { EXEC_LIMITS, isExecDiscoveryTool, isExecTool, pendingExecScript, type ScriptCall, type ScriptInput, type ScriptRef, type ScriptReply, type ScriptState } from '@cv/core/workspace/exec'
import type { ActionCtx } from '../../_generated/server'
import type { StreamExecutionArgs } from '../../validators/streams'
import { postSidecar } from '../sidecar'
import type { PreparedStreamStep } from '../stream/engineSetup'
import { STEP_DEADLINE_REASON, watchForStop } from '../stream/engineWatchdog'
import { isPendingSleep, nextSleepDeadline } from '../stream/sleep'
import { missingToolMessage, TOOL_RUNTIME_UNAVAILABLE } from '../tool/lookupErrors'
import { findToolName } from '../tool/manifest'
import { liveToolRuntime } from '../tool/sessionTools'
import { type ChildResult, discoverTools, runChild, unknownOutcome } from './children'
import { childId, type Invocation, type Journal, scriptJournal, type ScriptPart } from './parts'
import { loadExecResult, reserveExecStores, saveExecResult, storeExecResult } from './resultTransfer'
import { savedShell } from './shell'

type Outcome = 'none' | 'settled' | 'blocked' | 'handoff'
const endpoint = '/workspace/exec/'

async function advance(
  ref: ScriptRef,
  replies: ScriptReply[],
  signal: AbortSignal,
  parked = false,
) {
  for (let attempt = 0; attempt < 2; attempt++) {
    try {
      return await postSidecar<ScriptState>(endpoint + 'advance', {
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
  parent: ScriptPart,
) {
  const id = parent.cellId ?? crypto.randomUUID()
  const existing = parent.bootId
  if (existing) {
    const ref = { id, bootId: existing }
    if (parent.scriptInterrupted) {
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
  const { code } = parent.input as ScriptInput
  const state = await postSidecar<ScriptState>(endpoint + 'start', {
    ...ref,
    code,
  }, run.signal)
  return { state, ref }
}

async function finishInterruptedChild(
  run: Invocation,
  journal: Journal,
  child: ScriptPart,
) {
  if (child.state?.startsWith('output-') && !child.preliminary) return child
  if (child.scriptWaitingForInput) return child
  const job = child.scriptStarted && child.type === 'tool-shell'
    ? await savedShell(run, child)
    : null
  const errorText = child.sleepUntil !== undefined
    ? 'Sleep interrupted before the script resumed'
    : child.scriptStarted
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
  parent: ScriptPart,
  state: Exclude<ScriptState, { state: 'running' }>,
  ref: ScriptRef,
) {
  if (state.state === 'complete') {
    if (state.result) {
      if (!await saveExecResult(run, ref, parent.toolCallId!, state.result)) {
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
    part.scriptId === parent.toolCallId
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

function guestOnlyCall(call: ScriptCall) {
  return call.loadResult !== undefined || call.storeResult !== undefined
    || isExecTool(call.name)
    || call.name === ToolNames.DISPATCH_ERROR_TOOL
}

function dispatchGuestCall(
  run: Invocation,
  ref: ScriptRef,
  parent: ScriptPart,
  call: ScriptCall,
) {
  if (call.loadResult) return loadExecResult(run, call)
  if (call.storeResult) {
    return storeExecResult(run, ref, parent.toolCallId!, call)
  }
  return isExecDiscoveryTool(call.name)
    ? discoverTools(run, call)
    : Promise.resolve({
      sequence: call.sequence,
      error: 'Tool is not callable inside exec',
    })
}

async function reserveChildCalls(
  run: Invocation,
  journal: Journal,
  parent: ScriptPart,
  calls: ScriptCall[],
) {
  const fresh = calls.filter(call =>
    !guestOnlyCall(call) && !journal.byId(childId(call, parent))
  )
  if (!fresh.length) return

  const runtime = await liveToolRuntime(run.setup.toolRuntime)
  await journal.reserve(fresh, alias => {
    if (!runtime) return { errorText: TOOL_RUNTIME_UNAVAILABLE }
    const name = findToolName(runtime.current, alias)
    return name ? { name } : { errorText: missingToolMessage(alias, runtime.frozen) }
  })
}

function waitingForUser(
  journal: Journal,
  parent: ScriptPart,
  call: ScriptCall,
) {
  const part = journal.byId(childId(call, parent))
  return part?.state === 'approval-requested'
    || (part?.state === 'input-available' && part.scriptWaitingForInput)
}

function waitingForTimer(
  journal: Journal,
  parent: ScriptPart,
  call: ScriptCall,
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
  parent: ScriptPart,
  ref: ScriptRef,
  initial: ScriptState,
  deadline: number,
): Promise<Outcome> {
  const active = new Map<
    number,
    Promise<{ call: ScriptCall; result: ChildResult }>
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
      // Each load must see the budget after earlier replies reach the worker.
      const firstLoad = state.calls.find(call => call.loadResult)
      const available = handoff
        ? []
        : state.calls.filter(call =>
          !active.has(call.sequence)
          && (!call.loadResult || call === firstLoad)
          && !waitingForUser(journal, parent, call)
          && !waitingForTimer(journal, parent, call, now)
        )
      const next = available.slice(0, EXEC_LIMITS.concurrent - active.size)

      await reserveChildCalls(childRun, journal, parent, next)
      await reserveExecStores(childRun, ref, parent.toolCallId!, next)

      for (const call of next) {
        const dispatch = guestOnlyCall(call)
          ? dispatchGuestCall(childRun, ref, parent, call)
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

      const nextTimer = !handoff && active.size < EXEC_LIMITS.concurrent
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
        await journal.put({ ...child, scriptDelivered: true })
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

export async function resumeExecScript(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  setup: PreparedStreamStep,
  deadline: number,
): Promise<Outcome> {
  const parent: ScriptPart | undefined = (setup.output.parts as ScriptPart[])
    .find(pendingExecScript)
  if (!parent?.toolCallId) return 'none'

  const controller = new AbortController()
  const stop = watchForStop(ctx, execution, controller, {
    deadlineAt: deadline + 30_000,
  })
  const input = parent.input as ScriptInput | undefined
  const structured = input?.structured !== false
  const run = { ctx, execution, setup, signal: controller.signal, structured }
  const journal = scriptJournal(run, parent)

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
