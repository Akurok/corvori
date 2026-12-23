import { shutdownSidecar } from '@cv/sidecar/shutdown'
import { serve } from '@hono/node-server'
import { Hono } from 'hono'
import { streamSSE } from 'hono/streaming'
import assert from 'node:assert/strict'
import type { AddressInfo } from 'node:net'
import { test } from 'node:test'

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

  assert.equal(exitCode, 0)
  assert.ok(elapsed < 1000, `Shutdown took ${elapsed} ms`)
  assert.equal(events[0], 'shell')
  assert.ok(events.indexOf('evals') < events.indexOf('mcp-done'))
  assert.ok(events.indexOf('mcp-done') < events.indexOf('mcp-ops'))
  assert.ok(events.includes('cells'))
  assert.ok(events.includes('embeddings'))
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
    assert.equal(exitCode, 1)
    for (const subsystem of ['shell', 'mcp-ops', 'evals', 'cells', 'embeddings']) {
      assert.ok(drained.includes(subsystem), `Missing shutdown for ${subsystem}`)
    }
  } finally {
    console.error = originalError
  }
})
