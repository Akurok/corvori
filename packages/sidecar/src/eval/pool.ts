import { EVAL_LIMITS } from '@cv/core/interpreter/limits'
import { evaluateStaticRequest, type EvaluationReply, type EvaluationRequest, type EvaluationResult, hasDynamicDirectives } from '@cv/core/interpreter/request'
import { Worker } from 'node:worker_threads'

import { withWorkspaceOperation } from '../mcp/workspace/context'
import { assertSessionDirectoryLive, sessionDirectory } from '../session-files/storage'
import { respondToShell, type ShellCall } from './shell-bridge'
import type { EvalWorkerJob, EvalWorkerReply } from './worker'

export class EvaluationBusyError extends Error {
  constructor() {
    super('Dynamic evaluation is busy; please retry')
  }
}

type WorkerRequest = EvaluationRequest & {
  authorizedAgentDir?: string
  authorizedSessionId?: string
  authorizedWorkDir?: string
  authorizedWorkDirs?: string[]
}

type WorkerOptions = {
  signal?: AbortSignal
  shell?: (args: string[], signal: AbortSignal) => Promise<string>
}

type Slot = { active: number; queue: Array<() => void> }

type PooledWorker = {
  worker: Worker
  jobs: number
  idleTimer?: ReturnType<typeof setTimeout>
  onIdleError?: () => void
  onIdleExit?: () => void
}

const IDLE_WORKER_TTL_MS = 60_000
const MAX_IDLE_WORKERS = EVAL_LIMITS.concurrency
const MAX_WORKER_JOBS = 200
const WORKER_SCRIPT = new URL('./worker.js', import.meta.url)

const ordinary: Slot = { active: 0, queue: [] }
const authored: Slot = { active: 0, queue: [] }
const idleWorkers: PooledWorker[] = []
let nextJobId = 0

/** Keeps indefinitely waiting authored commands out of the ordinary worker pool. */
export async function evaluateInWorker(
  request: WorkerRequest,
  options: WorkerOptions = {},
): Promise<EvaluationResult> {
  options.signal?.throwIfAborted()
  if (!hasDynamicDirectives(request.texts)) {
    if (request.authorizedSessionId) {
      await assertSessionDirectoryLive(request.authorizedSessionId)
    }
    return evaluateStaticRequest(request)
  }

  const slot = options.shell ? authored : ordinary
  await acquire(slot, options.signal)
  try {
    options.signal?.throwIfAborted()
    const { authorizedSessionId } = request
    if (!authorizedSessionId) return await runWorker(request, options)
    return await withWorkspaceOperation(authorizedSessionId, async () => {
      await assertSessionDirectoryLive(authorizedSessionId)
      return runWorker(request, options, sessionDirectory(authorizedSessionId))
    })
  } finally {
    const next = slot.queue.shift()
    if (next) next()
    else slot.active--
  }
}

/** Terminates all idle pooled evaluation workers during shutdown. */
export async function shutdownEvalWorkers() {
  const entries = idleWorkers.splice(0)
  await Promise.allSettled(
    entries.map((entry) => {
      clearIdleHooks(entry)
      return entry.worker.terminate()
    }),
  )
}

function checkoutWorker(): PooledWorker {
  const existing = idleWorkers.pop()
  if (existing) {
    clearIdleHooks(existing)
    existing.worker.ref()
    existing.jobs++
    return existing
  }

  const worker = new Worker(WORKER_SCRIPT, {
    env: {},
    resourceLimits: { maxOldGenerationSizeMb: 128, stackSizeMb: 4 },
  })
  return { worker, jobs: 1 }
}

function parkWorker(entry: PooledWorker) {
  if (
    idleWorkers.length >= MAX_IDLE_WORKERS
    || entry.jobs >= MAX_WORKER_JOBS
  ) {
    void entry.worker.terminate().catch(() => {})
    return
  }

  entry.onIdleError = () => evictIdleWorker(entry, true)
  entry.onIdleExit = () => evictIdleWorker(entry, false)
  entry.worker.once('error', entry.onIdleError)
  entry.worker.once('exit', entry.onIdleExit)
  entry.idleTimer = setTimeout(
    () => evictIdleWorker(entry, true),
    IDLE_WORKER_TTL_MS,
  )
  entry.idleTimer.unref()
  entry.worker.unref()
  idleWorkers.push(entry)
}

function clearIdleHooks(entry: PooledWorker) {
  clearTimeout(entry.idleTimer)
  entry.idleTimer = undefined
  if (entry.onIdleError) {
    entry.worker.off('error', entry.onIdleError)
    entry.onIdleError = undefined
  }
  if (entry.onIdleExit) {
    entry.worker.off('exit', entry.onIdleExit)
    entry.onIdleExit = undefined
  }
}

function evictIdleWorker(entry: PooledWorker, terminate: boolean) {
  clearIdleHooks(entry)
  const index = idleWorkers.indexOf(entry)
  if (index !== -1) idleWorkers.splice(index, 1)
  if (terminate) void entry.worker.terminate().catch(() => {})
}

async function acquire(slot: Slot, signal?: AbortSignal) {
  if (signal?.aborted) throw signal.reason
  if (slot.active < EVAL_LIMITS.concurrency) {
    slot.active++
    return
  }
  if (slot.queue.length >= EVAL_LIMITS.queueLength) {
    throw new EvaluationBusyError()
  }
  await new Promise<void>((resolve, reject) => {
    const ready = () => {
      signal?.removeEventListener('abort', cancel)
      resolve()
    }
    const cancel = () => {
      const index = slot.queue.indexOf(ready)
      if (index !== -1) slot.queue.splice(index, 1)
      reject(signal?.reason)
    }
    slot.queue.push(ready)
    signal?.addEventListener('abort', cancel, { once: true })
  })
}

function runWorker(
  request: WorkerRequest,
  options: WorkerOptions,
  authorizedSessionDir?: string,
) {
  return new Promise<EvaluationResult>((resolve, reject) => {
    const entry = checkoutWorker()
    const { worker } = entry
    const jobId = ++nextJobId

    const commandAbort = new AbortController()
    let settled = false
    let command: Promise<void> | undefined
    let remaining = EVAL_LIMITS.deadlineMs as number
    let resumedAt = Date.now()
    const onTimeout = () => fail('Dynamic evaluation timed out')
    let timer = setTimeout(onTimeout, remaining)

    function finish(reply: EvaluationReply, reusable: boolean) {
      if (settled) return
      settled = true
      commandAbort.abort()
      clearTimeout(timer)
      options.signal?.removeEventListener('abort', cancel)
      worker.off('message', onMessage)
      worker.off('error', onError)
      worker.off('exit', onExit)

      if (reusable && reply.ok && entry.jobs < MAX_WORKER_JOBS) {
        parkWorker(entry)
        void Promise.allSettled([command]).then(() => resolve(reply.result))
        return
      }

      void Promise.allSettled([worker.terminate(), command]).then(() => {
        if (reply.ok) resolve(reply.result)
        else reject(new Error(reply.error))
      })
    }

    const fail = (error: string) => finish({ ok: false, error }, false)
    const cancel = () => fail('Prompt evaluation stopped')
    const onError = () => fail('Dynamic evaluation worker failed')
    const onExit = () => fail('Dynamic evaluation worker stopped')

    async function runShell(call: ShellCall) {
      const output = await options
        .shell?.(call.args, commandAbort.signal)
        .catch(() => 'Error: could not run shell command')
      if (settled) return
      resumedAt = Date.now()
      timer = setTimeout(onTimeout, Math.max(0, remaining))
      respondToShell(call, output ?? 'Error: not an admin')
    }

    const onMessage = (message: EvalWorkerReply | ShellCall) => {
      if (settled) return
      if (message.type === 'shell') {
        clearTimeout(timer)
        remaining -= Date.now() - resumedAt
        command = runShell(message)
        return
      }
      if (message.type === 'reply' && message.id === jobId) {
        finish(message.reply, true)
      }
    }

    options.signal?.addEventListener('abort', cancel, { once: true })
    worker.on('message', onMessage)
    worker.once('error', onError)
    worker.once('exit', onExit)

    try {
      worker.postMessage({
        id: jobId,
        payload: {
          ...request,
          authorizedSessionDir,
          shellEnabled: !!options.shell,
        },
      } satisfies EvalWorkerJob)
    } catch {
      fail('Dynamic evaluation worker failed')
    }
  })
}
