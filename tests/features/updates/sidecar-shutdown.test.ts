import { shutdownSidecar } from '@cv/sidecar/shutdown'
import { serve } from '@hono/node-server'
import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import type { AddressInfo } from 'node:net'

test('shutdownSidecar closes active streaming connections promptly and drains subsystems in parallel', async () => {
  const app = new Hono()
  app.get('/stream', (c) =>
    streamSSE(c, async (sse) => {
      await sse.writeSSE({ event: 'open', data: 'ok' })
      await new Promise<void>((resolve) => {
        sse.onAbort(() => resolve())
      })
    }))

  const server = serve({ fetch: app.fetch, hostname: '127.0.0.1', port: 0 })
  await new Promise<void>((resolve) => {
    if (server.listening) resolve()
    else server.once('listening', () => resolve())
  })
  const { port } = server.address() as AddressInfo

  const controller = new AbortController()
  const response = await fetch(`http://127.0.0.1:${port}/stream`, {
    signal: controller.signal,
  })
  const reader = response.body!.getReader()
  await reader.read()

  const events: string[] = []
  let releaseMcp!: () => void
  const mcpClosed = new Promise<void>((resolve) => {
    releaseMcp = resolve
  })

  const started = performance.now()
  const shutdown = shutdownSidecar({
    server,
    killShellJobs: () => events.push('shell'),
    closeMcpRegistry: async () => {
      events.push('mcp-start')
      await mcpClosed
      events.push('mcp-done')
    },
    drainMcpOperations: async () => {
      events.push('mcp-ops')
    },
    drainEvaluations: async () => {
      events.push('evals')
      releaseMcp()
    },
    drainCells: async () => {
      events.push('cells')
    },
    shutdownEmbeddings: async () => {
      events.push('embeddings')
    },
  })

  const exitCode = await shutdown
  const elapsed = performance.now() - started
  controller.abort()
  await reader.cancel().catch(() => {})

  expect(exitCode).toBe(0)
  expect(elapsed).toBeLessThan(1000)
  expect(events[0]).toBe('shell')
  expect(events.indexOf('evals')).toBeLessThan(events.indexOf('mcp-done'))
  expect(events.indexOf('mcp-done')).toBeLessThan(events.indexOf('mcp-ops'))
  expect(events).toContain('cells')
  expect(events).toContain('embeddings')
})

test('shutdownSidecar still drains other subsystems and returns exit code 1 when MCP close fails', async () => {
  const server = serve({
    fetch: () => new Response('ok'),
    hostname: '127.0.0.1',
    port: 0,
  })
  await new Promise<void>((resolve) => {
    if (server.listening) resolve()
    else server.once('listening', () => resolve())
  })

  const drained: string[] = []
  const originalError = console.error
  console.error = () => {}
  try {
    const exitCode = await shutdownSidecar({
      server,
      killShellJobs: () => drained.push('shell'),
      closeMcpRegistry: async () => {
        throw new Error('mcp failure')
      },
      drainMcpOperations: async () => {
        drained.push('mcp-ops')
      },
      drainEvaluations: async () => {
        drained.push('evals')
      },
      drainCells: async () => {
        drained.push('cells')
      },
      shutdownEmbeddings: async () => {
        drained.push('embeddings')
      },
    })
    expect(exitCode).toBe(1)
    expect(drained).toEqual(
      expect.arrayContaining(['shell', 'mcp-ops', 'evals', 'cells', 'embeddings']),
    )
  } finally {
    console.error = originalError
  }
})
