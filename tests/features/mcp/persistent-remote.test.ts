import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js'
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js'
import { McpRegistry } from '@cv/sidecar/mcp/external/registry'
import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { mcpText } from '~/tests/helpers/mcp-result'

test('remote clients preserve independent state and replace expired HTTP sessions without replay', async () => {
  const transports = new Map<string, WebStandardStreamableHTTPServerTransport>()
  let starts = 0
  let expired: string | undefined
  const server = Bun.serve({
    port: 0,
    fetch: async (request) => {
      const id = request.headers.get('mcp-session-id')
      if (id && id === expired) return new Response(null, { status: 404 })
      let transport = id ? transports.get(id) : undefined
      if (!transport) {
        starts++
        let count = 0
        const mcp = new McpServer({ name: 'stateful-remote', version: '1' })
        mcp.registerTool('counter', { inputSchema: {} }, () => ({
          content: [{ type: 'text', text: String(++count) }],
        }))
        transport = new WebStandardStreamableHTTPServerTransport({
          sessionIdGenerator: randomUUID,
          enableJsonResponse: true,
          onsessioninitialized: (sessionId) => {
            transports.set(sessionId, transport!)
          },
        })
        await mcp.connect(transport)
      }
      return transport.handleRequest(request)
    },
  })
  const registry = new McpRegistry()
  const connection = {
    transport: 'http' as const,
    url: `http://localhost:${server.port}/mcp`,
  }
  const scope = (key: string) => ({
    key,
    ownerId: 'owner',
    sessionId: key,
    agentId: 'agent',
    serverId: 'remote',
    revision: '1',
  })
  try {
    const first = await registry.connect(scope('one'), connection)
    expect(
      mcpText(await registry.call(first.scope, 'counter', {}, first)),
    ).toBe('1')
    await registry.connect(first.scope, connection, first)
    expect(
      mcpText(await registry.call(first.scope, 'counter', {}, first)),
    ).toBe('2')
    const second = await registry.connect(scope('two'), connection)
    expect(
      mcpText(await registry.call(second.scope, 'counter', {}, second)),
    ).toBe('1')
    expect(starts).toBe(2)

    expired = transports.keys().next().value
    await expect(registry.call(first.scope, 'counter', {}, first)).rejects.toThrow()
    expect(registry.status(first.scope)).toMatchObject({
      state: 'lost',
      reason: expect.stringContaining('expired'),
    })
    expect(starts).toBe(2)
    const replacement = await registry.connect({
      ...first.scope,
      key: 'one-replacement',
      epoch: 1,
    }, connection)
    expect(mcpText(await registry.call(replacement.scope, 'counter', {}, replacement))).toBe('1')
    expect(mcpText(await registry.call(second.scope, 'counter', {}, second))).toBe('2')

  } finally {
    await registry.close()
    await Promise.all(
      [...transports.values()].map((transport) => transport.close()),
    )
    server.stop(true)
  }
})
