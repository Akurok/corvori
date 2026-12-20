import type { SSEStreamingApi } from 'hono/streaming'

import type { ShellJobStream, ShellStreamEvent } from './registry'

const PING_MS = 15_000
const PING = Symbol('ping')

/** Replays the snapshot then pushes live events, with an idle keep-alive ping. */
export async function pumpShellJobStream(
  sse: SSEStreamingApi,
  stream: ShellJobStream,
  maxBytes?: number,
) {
  const { initial, status, exitCode, background, waiting, registered, events } = stream
  let aborted = false
  let sent = 0
  sse.onAbort(() => {
    aborted = true
    stream.unsubscribe()
  })

  const budgetSpent = () => maxBytes !== undefined && sent >= maxBytes

  try {
    if (initial.chunk) {
      sent += await writeChunk(sse, {
        text: initial.chunk,
        nextOffset: initial.nextOffset,
        bufferStart: initial.bufferStart,
      })
    }

    if (!registered || status !== 'running') {
      await sse.writeSSE({
        event: 'end',
        data: JSON.stringify({ status, exitCode, ...stream.diagnostics }),
      })
      return
    }

    if (budgetSpent()) return

    await sse.writeSSE({
      event: 'meta',
      data: JSON.stringify({ background, waiting }),
    })

    let pending = events.next()
    const pinger = createIdlePinger(() => aborted)
    try {
      while (!aborted && !budgetSpent()) {
        const result = await pinger.race(pending)
        if (result === PING) {
          await sse.write(': ping\n\n')
          continue
        }
        if (result.done) break
        pending = events.next()
        pinger.touch()
        const { open, bytes } = await writeEvent(sse, result.value)
        sent += bytes
        if (!open) break
      }
    } finally {
      pinger.dispose()
    }
  } finally {
    stream.unsubscribe()
    await events.return?.(undefined).catch(() => {})
  }
}

/** Reuses a single idle timer across events instead of allocating one per chunk. */
function createIdlePinger(isAborted: () => boolean) {
  let timer: ReturnType<typeof setTimeout> | undefined
  let nextPingAt = Date.now() + PING_MS
  let onPing: (() => void) | undefined

  const schedule = () => {
    if (timer) return
    const delay = Math.max(1, nextPingAt - Date.now())
    timer = setTimeout(() => {
      timer = undefined
      if (isAborted()) return
      if (Date.now() < nextPingAt) {
        schedule()
        return
      }
      nextPingAt = Date.now() + PING_MS
      onPing?.()
    }, delay)
    timer.unref?.()
  }

  return {
    touch() {
      nextPingAt = Date.now() + PING_MS
    },
    race<T>(pending: Promise<T>): Promise<T | typeof PING> {
      schedule()
      return new Promise<T | typeof PING>((resolve, reject) => {
        let settled = false
        onPing = () => {
          if (settled) return
          settled = true
          onPing = undefined
          resolve(PING)
        }
        pending.then(
          (value) => {
            if (settled) return
            settled = true
            onPing = undefined
            resolve(value)
          },
          (error) => {
            if (settled) return
            settled = true
            onPing = undefined
            reject(error)
          },
        )
      })
    },
    dispose() {
      clearTimeout(timer)
      timer = undefined
      onPing = undefined
    },
  }
}

/** Writes a chunk frame and returns the payload byte count. */
async function writeChunk(
  sse: SSEStreamingApi,
  payload: { text: string; nextOffset: number; bufferStart?: number },
): Promise<number> {
  const data = JSON.stringify(payload)
  await sse.writeSSE({ event: 'chunk', data })
  return data.length
}

/** Writes one event. `open` is false once the `end` event is sent. */
async function writeEvent(
  sse: SSEStreamingApi,
  ev: ShellStreamEvent,
): Promise<{ open: boolean; bytes: number }> {
  if (ev.type === 'chunk') {
    const bytes = await writeChunk(sse, {
      text: ev.text,
      nextOffset: ev.nextOffset,
    })
    return { open: true, bytes }
  }
  if (ev.type === 'meta') {
    await sse.writeSSE({
      event: 'meta',
      data: JSON.stringify({ background: ev.background, waiting: ev.waiting }),
    })
    return { open: true, bytes: 0 }
  }

  const { type: _type, ...end } = ev
  await sse.writeSSE({
    event: 'end',
    data: JSON.stringify(end),
  })
  return { open: false, bytes: 0 }
}
