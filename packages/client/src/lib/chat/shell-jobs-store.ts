import type { ShellJobSummary } from '@cv/core/types/tools'

export type ListShellJobs = (args: {
  sessionId: string
}) => Promise<{ jobs: ShellJobSummary[] }>

const POLL_INTERVAL_MS = 2500

const listeners = new Set<() => void>()
/** Jobs optimistically hidden until the sidecar stops reporting them. */
const dropped = new Set<string>()
/** Per-session demand counts requesting continuous polling while active. */
const activeDemand = new Map<string, number>()

export const NO_JOBS: ShellJobSummary[] = []

let rawJobs = NO_JOBS
let jobs = NO_JOBS
let subscribers = 0
let activeSession: string | null = null
let listJobs: ListShellJobs | null = null
let timer: ReturnType<typeof setTimeout> | undefined
let inFlight = false
let needsInitialPoll = false
let visibilityAttached = false
let generation = 0

export type RetainShellJobsOptions = {
  /** Whether this consumer wants continuous polling even when no live jobs are known. */
  active?: boolean
}

export function getShellJobs(sessionId = activeSession): ShellJobSummary[] {
  return sessionId === activeSession ? jobs : NO_JOBS
}

/** Resolves a part to its own job without accepting a reused tool call id. */
export function findShellJob(
  jobs: ShellJobSummary[],
  jobId: string | undefined,
  toolCallId: string | undefined,
): ShellJobSummary | undefined {
  if (jobId) return jobs.find((job) => job.jobId === jobId)
  if (!toolCallId) return undefined

  for (let index = jobs.length - 1; index >= 0; index -= 1) {
    const job = jobs[index]
    if (
      job.toolCallId === toolCallId
      && (job.status === 'running' || job.status === 'background')
    ) {
      return job
    }
  }
  return undefined
}

export function subscribeToShellJobs(listener: () => void) {
  listeners.add(listener)
  return () => {
    listeners.delete(listener)
  }
}

/** Hides a job locally, for a kill whose effect has not landed yet. */
export function dropShellJob(jobId: string) {
  dropped.add(jobId)
  publish(jobs.filter((job) => job.jobId !== jobId))
}

/**
 * Registers active polling demand for `sessionId` (e.g. an active stream or
 * in-flight shell block) without resetting cached jobs when demand toggles.
 */
export function retainShellPolling(sessionId: string | null): () => void {
  if (!sessionId) return () => {}

  const next = (activeDemand.get(sessionId) ?? 0) + 1
  activeDemand.set(sessionId, next)

  if (sessionId === activeSession && !inFlight && !timer) {
    schedule(0)
  }

  let released = false
  return () => {
    if (released) return
    released = true
    const remaining = (activeDemand.get(sessionId) ?? 0) - 1
    if (remaining <= 0) activeDemand.delete(sessionId)
    else activeDemand.set(sessionId, remaining)
  }
}

/**
 * Starts (or joins) shell job tracking for `sessionId`. Performs one initial
 * fetch on open, then continues polling only while active demand or live jobs
 * exist and the document is visible.
 */
export function retainShellJobs(
  sessionId: string | null,
  list: ListShellJobs,
  options: RetainShellJobsOptions = {},
): () => void {
  if (!sessionId) return () => {}

  listJobs = list
  const releaseDemand = options.active === false
    ? () => {}
    : retainShellPolling(sessionId)

  subscribers += 1
  attachVisibility()

  // Joining an already tracked session must not restart its timer, or
  // scrolling a list of terminals would poll on every mount
  if (sessionId !== activeSession) {
    reset(sessionId)
    schedule(0)
  } else if (subscribers === 1) {
    needsInitialPoll = true
    schedule(0)
  }

  let released = false
  return () => {
    if (released) return
    released = true
    releaseDemand()
    subscribers -= 1
    if (subscribers <= 0) {
      reset(null)
      detachVisibility()
    }
  }
}

function hasLiveJob(list: ShellJobSummary[]): boolean {
  return list.some(
    (job) => job.status === 'running' || job.status === 'background',
  )
}

function shouldPoll(): boolean {
  if (subscribers <= 0 || !activeSession) return false
  return (activeDemand.get(activeSession) ?? 0) > 0 || hasLiveJob(rawJobs)
}

function isDocumentHidden(): boolean {
  return typeof document !== 'undefined' && document.visibilityState === 'hidden'
}

function clearTimer() {
  clearTimeout(timer)
  timer = undefined
}

function handleVisibilityChange() {
  if (isDocumentHidden()) {
    clearTimer()
    return
  }
  if (subscribers > 0 && !inFlight && !timer && (needsInitialPoll || shouldPoll())) {
    schedule(0)
  }
}

function attachVisibility() {
  if (visibilityAttached || typeof document === 'undefined') return
  document.addEventListener('visibilitychange', handleVisibilityChange)
  visibilityAttached = true
}

function detachVisibility() {
  if (!visibilityAttached || typeof document === 'undefined') return
  document.removeEventListener('visibilitychange', handleVisibilityChange)
  visibilityAttached = false
}

function reset(sessionId: string | null) {
  generation += 1
  clearTimer()
  inFlight = false
  needsInitialPoll = sessionId !== null
  activeSession = sessionId
  rawJobs = NO_JOBS
  dropped.clear()
  publish(NO_JOBS)
}

function schedule(delay: number) {
  clearTimer()
  if (!activeSession || isDocumentHidden()) return
  const current = generation
  timer = setTimeout(() => {
    timer = undefined
    void poll(current)
  }, delay)
}

async function poll(current: number) {
  const sessionId = activeSession
  if (!sessionId || !listJobs || current !== generation || isDocumentHidden()) {
    return
  }

  needsInitialPoll = false
  inFlight = true
  try {
    const result = await listJobs({ sessionId })
    if (current === generation) {
      rawJobs = result.jobs
      publish(result.jobs)
    }
  } catch {
    // Keep the last known list
  } finally {
    if (current === generation) inFlight = false
  }
  if (current === generation && shouldPoll()) schedule(POLL_INTERVAL_MS)
}

function publish(next: ShellJobSummary[]) {
  for (const jobId of dropped) {
    if (!next.some((job) => job.jobId === jobId)) dropped.delete(jobId)
  }

  const visible = next.filter((job) => !dropped.has(job.jobId))
  if (sameJobs(jobs, visible)) return

  jobs = visible.length ? visible : NO_JOBS
  listeners.forEach((listener) => listener())
}

/** Compares what consumers actually render. */
function sameJobs(a: ShellJobSummary[], b: ShellJobSummary[]): boolean {
  return (
    a.length === b.length
    && a.every((job, index) => {
      const other = b[index]
      return (
        job.jobId === other.jobId
        && job.status === other.status
        && job.waiting === other.waiting
        && job.background === other.background
        && job.mode === other.mode
        && job.allowInteractiveShells === other.allowInteractiveShells
      )
    })
  )
}
