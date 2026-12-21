import type { SandboxAvailability } from '@cv/core/shell/job-protocol'
import { errorMessage } from '@cv/core/utils/errors'

import { error } from '../errors'
import { sidecarRequest } from './sidecarTransport'

const DEFAULT_SIDECAR_URL = 'http://localhost:3212'
const DEFAULT_SIDECAR_GET_TIMEOUT_MS = 10_000

export function sidecarUrl(): string {
  return process.env.SIDECAR_URL || DEFAULT_SIDECAR_URL
}

export async function postSidecar<T>(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(
    `${sidecarUrl()}${path}`,
    sidecarRequest({
      method: 'POST',
      signal,
      body: JSON.stringify(body),
      headers: { 'Content-Type': 'application/json' },
    }),
  )

  if (!response.ok) await sidecarError(response)

  return (await response.json()) as T
}

export async function getSidecar<T>(
  path: string,
  signal: AbortSignal = AbortSignal.timeout(DEFAULT_SIDECAR_GET_TIMEOUT_MS),
): Promise<T> {
  const response = await fetch(
    `${sidecarUrl()}${path}`,
    sidecarRequest({ signal }),
  )

  if (!response.ok) await sidecarError(response)

  return (await response.json()) as T
}

export async function sidecarSandboxAvailability(): Promise<SandboxAvailability> {
  return getSidecar<SandboxAvailability>('/shell/sandbox/status').catch(() => ({
    status: 'unavailable',
    detail: 'The sidecar sandbox did not respond',
  }))
}

let defaultShell: string | undefined

/** The shell the sidecar falls back to when nothing is configured. */
export async function sidecarDefaultShell(): Promise<string | undefined> {
  if (defaultShell) return defaultShell

  try {
    const response = await fetch(
      `${sidecarUrl()}/shell/info`,
      sidecarRequest({
        signal: AbortSignal.timeout(DEFAULT_SIDECAR_GET_TIMEOUT_MS),
      }),
    )
    if (!response.ok) return undefined
    const { shell } = (await response.json()) as { shell?: string }
    defaultShell = shell
    return shell
  } catch {
    return undefined
  }
}

export type ShellStreamEvent = { event: string; data: string }

/** Opens an SSE endpoint and yields parsed `{ event, data }` frames. */
export async function* openShellStream(
  path: string,
  query: Record<string, string>,
  signal?: AbortSignal,
): AsyncGenerator<ShellStreamEvent> {
  const url = `${sidecarUrl()}${path}?${new URLSearchParams(query).toString()}`
  const response = await fetch(
    url,
    sidecarRequest({
      headers: { Accept: 'text/event-stream' },
      signal,
    }),
  )

  if (response.status === 404) error('Job not found for this session', 404)
  if (!response.ok) await sidecarError(response)
  if (!response.body) error('Local server sent no stream', 500)

  const reader = response.body.getReader()
  const decoder = new TextDecoder()
  let buffer = ''
  try {
    while (true) {
      const { done, value } = await reader.read()
      if (done) break
      buffer += decoder.decode(value, { stream: true })
      let boundary: number
      while ((boundary = buffer.indexOf('\n\n')) !== -1) {
        const frame = parseSseFrame(buffer.slice(0, boundary))
        buffer = buffer.slice(boundary + 2)
        if (frame) yield frame
      }
    }
  } finally {
    await reader.cancel().catch(() => {})
  }
}

function parseSseFrame(raw: string): ShellStreamEvent | null {
  let event = 'message'
  const data: string[] = []
  for (const line of raw.split('\n')) {
    if (line.startsWith(':')) continue
    if (line.startsWith('event:')) event = line.slice(6).trim()
    else if (line.startsWith('data:')) {
      data.push(line.slice(5).replace(/^ /, ''))
    }
  }
  return data.length ? { event, data: data.join('\n') } : null
}

async function sidecarError(response: Response): Promise<never> {
  const body = await response.text().catch(() => '')
  const message = errorMessage(body) ?? response.statusText ?? 'Request failed'
  error(message, response.status)
}
