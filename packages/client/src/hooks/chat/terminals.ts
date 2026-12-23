import { convexSiteUrl, getConvexToken } from '@/hooks/http'
import type { ShellJobStatus, ShellJobSummary } from '@/lib/chat'
import { dropShellJob, findShellJob, getShellJobs, type ListShellJobs, NO_JOBS, retainShellJobs, retainShellPolling, subscribeToShellJobs } from '@/lib/chat/shell-jobs-store'
import { readSse, type SseFrame } from '@/lib/sse'
import { sleep } from '@/lib/utils'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useAction } from 'convex/react'
import { useEffect, useMemo, useState, useSyncExternalStore } from 'react'

const RECONNECT_DELAY_MS = 500
// Matches the sidecar's terminal-tail cap (see model/tool/shell.ts)
const TERM_TAIL_CHARS = 48_000

export type SessionJobs = {
  jobs: ShellJobSummary[]
  /** Optimistically remove a job. */
  dropJob: (jobId: string) => void
}

/** Subscribes to the session's sidecar jobs, polled once for all consumers. */
export function useSessionJobs(
  sessionId: Id<'sessions'> | null,
  enabled = true,
  active = true,
): SessionJobs {
  const list = useAction(api.actions.terminals.list) as ListShellJobs
  const jobs = useSyncExternalStore(subscribeToShellJobs,
    () => enabled ? getShellJobs(sessionId) : NO_JOBS)

  useEffect(
    () => retainShellJobs(enabled ? sessionId : null, list, { active: false }),
    [sessionId, enabled, list],
  )
  useEffect(
    () => retainShellPolling(enabled && active ? sessionId : null),
    [sessionId, enabled, active],
  )

  return { jobs, dropJob: dropShellJob }
}

/**
 * The live job a tool call is running, if any. Lets a terminal reattach to a
 * job the persisted tool output knows nothing about.
 */
export function useLiveShellJob(
  sessionId: Id<'sessions'> | null,
  enabled: boolean,
  toolCallId: string | undefined,
  jobId?: string,
): ShellJobSummary | undefined {
  const { jobs } = useSessionJobs(sessionId, enabled)

  return useMemo(
    () => findShellJob(jobs, jobId, toolCallId),
    [jobs, toolCallId, jobId],
  )
}

export type JobTail = {
  term: string
  termOffset: number
  status: ShellJobStatus | undefined
  /** Sidecar reports the terminal is blocked waiting for input. */
  waiting: boolean
}

type JobTailState = { key: string; tail: JobTail }

const EMPTY_TAIL: JobTail = {
  term: '',
  termOffset: 0,
  status: undefined,
  waiting: false,
}

// Cache tails to keep the DOM stable
const MAX_CACHED_TAILS = 32
const tailCache = new Map<string, JobTail>()

function cacheTail(key: string, tail: JobTail) {
  tailCache.delete(key)
  tailCache.set(key, tail)
  while (tailCache.size > MAX_CACHED_TAILS) {
    const oldest = tailCache.keys().next().value
    if (oldest === undefined) break
    tailCache.delete(oldest)
  }
}

/**
 * Tails a running job's output via SSE stream proxied by Convex.
 * Reconnects from the last offset when the stream closes.
 */
export function useJobTail(
  sessionId: Id<'sessions'> | null,
  jobId: string,
  enabled: boolean,
): JobTail {
  const cacheKey = `${sessionId}:${jobId}`
  const [state, setState] = useState<JobTailState>(() => ({
    key: cacheKey,
    tail: tailCache.get(cacheKey) ?? EMPTY_TAIL,
  }))
  const tail = state.key === cacheKey
    ? state.tail
    : (tailCache.get(cacheKey) ?? EMPTY_TAIL)

  if (state.key !== cacheKey) {
    setState({ key: cacheKey, tail })
  }

  useEffect(() => {
    if (!enabled || !sessionId || !jobId) return

    const key = `${sessionId}:${jobId}`
    const cached = tailCache.get(key) ?? EMPTY_TAIL
    let active = true
    let controller: AbortController | null = null
    let offset = cached.termOffset + cached.term.length
    let buffer = cached.term
    let status = cached.status
    let waiting = cached.waiting

    const update = (next: JobTail) => {
      cacheTail(key, next)

      // Other readers may have cached this output without updating this one.
      setState((prev) => {
        const tailUnchanged = prev.key === key
          && prev.tail.term === next.term
          && prev.tail.termOffset === next.termOffset
          && prev.tail.status === next.status
          && prev.tail.waiting === next.waiting
        return tailUnchanged ? prev : { key, tail: next }
      })
    }

    const emit = () =>
      update({
        term: buffer,
        termOffset: offset - buffer.length,
        status,
        waiting,
      })

    const handle = (frame: SseFrame): boolean => {
      if (frame.event === 'chunk') {
        const { text, nextOffset } = JSON.parse(frame.data) as {
          text: string
          nextOffset: number
        }
        const contiguous = nextOffset - text.length === offset
        buffer = (contiguous ? buffer + text : text).slice(-TERM_TAIL_CHARS)
        offset = nextOffset
        emit()
        return true
      }
      if (frame.event === 'meta') {
        const meta = JSON.parse(frame.data) as {
          background: boolean
          waiting?: boolean
        }
        status = meta.background ? 'background' : 'running'
        waiting = meta.waiting ?? false
        emit()
        return true
      }
      const { status: next } = JSON.parse(frame.data) as {
        status: ShellJobStatus
      }
      status = next
      waiting = false
      emit()
      return false
    }

    const run = async () => {
      while (active) {
        controller = new AbortController()
        let response: Response
        try {
          const token = await getConvexToken()
          if (!active) return
          response = await fetch(streamUrl(sessionId, jobId, offset), {
            headers: {
              Accept: 'text/event-stream',
              ...(token ? { Authorization: `Bearer ${token}` } : {}),
            },
            credentials: 'include',
            signal: controller.signal,
          })
        } catch {
          if (!active) return
          await sleep(RECONNECT_DELAY_MS)
          continue
        }

        if (!active) return
        if (response.status === 404) {
          status = 'lost'
          emit()
          return
        }
        if (!response.ok || !response.body) {
          if (!active) return
          await sleep(RECONNECT_DELAY_MS)
          continue
        }

        let receivedAny = false
        try {
          for await (const event of readSse(response.body)) {
            if (!active) return
            receivedAny = true
            if (!handle(event)) return
          }
        } catch {
          receivedAny = false // treat a mid-stream error as a failed attempt
        }
        if (!active) return
        if (!receivedAny) await sleep(RECONNECT_DELAY_MS)
      }
    }

    void run()
    return () => {
      active = false
      controller?.abort()
    }
  }, [sessionId, jobId, enabled])

  return tail
}

function streamUrl(sessionId: string, jobId: string, offset: number): string {
  const query = new URLSearchParams({
    sessionId,
    jobId,
    offset: String(offset),
  })
  return `${convexSiteUrl()}/shell/stream?${query.toString()}`
}
