import type { McpConnection, McpRuntimeScope, McpRuntimeStatus } from '@cv/core/types'
import type { McpProgress } from '@cv/core/types/mcp-operation'
import type { McpProtocolRequest } from '@cv/core/types/mcp-protocol'
import { mcpResult } from '@cv/core/types/mcp-result'
import type { Client } from '@modelcontextprotocol/sdk/client/index.js'
import { StreamableHTTPClientTransport, StreamableHTTPError } from '@modelcontextprotocol/sdk/client/streamableHttp.js'
import { ToolListChangedNotificationSchema } from '@modelcontextprotocol/sdk/types.js'
import { createHash, randomUUID } from 'node:crypto'

import { assertToolkitRevision } from '../../toolkits/manifest'
import { connectExternalClient } from './client'
import { McpDiagnostics } from './diagnostics'
import { discoverTools } from './discovery'
import { sameRuntimeScope } from './operation-record'
import { initializationContext, requestProtocol } from './protocol'

type Entry = {
  binding: string
  status: McpRuntimeStatus
  toolkitBinding?: McpConnection['toolkitBinding']
  fingerprint: string
  client?: Client
  connecting: Promise<void>
  queue: Promise<unknown>
  diagnostics: McpDiagnostics
  startup: AbortController
  touchedAt: number
  catalogChanges: number
  diagnostic?: string
}

type Expectation = { bootId?: string; generation?: string; expiresAt?: number }
const DIAGNOSTIC_CHARS = 1024

export class McpStartupError extends Error {
  constructor(message: string, readonly stderr: string) {
    super(message)
  }
}

/** Owns persistent clients; a lost connection requires a new scope key. */
export class McpRegistry {
  readonly bootId = randomUUID()
  private entries = new Map<string, Entry>()
  private retired = new Map<string, number>()
  private fences = new Map<string, { epoch: number; key: string; at: number }>()
  private shuttingDown = false

  constructor(private readonly maxConnections = 64) {}

  private binding(scope: McpRuntimeScope) {
    return JSON.stringify([
      scope.ownerId,
      scope.sessionId,
      scope.agentId,
      scope.serverId,
    ])
  }

  /** Rejects late authorizations before they can replace a newer analysis process. */
  private async fenceScope(scope: McpRuntimeScope) {
    const binding = this.binding(scope)
    const previous = this.fences.get(binding)
    const epoch = scope.epoch ?? 0

    const superseded = previous
      && (previous.epoch > epoch
        || (previous.epoch === epoch && previous.key !== scope.key))
    if (superseded) {
      throw new Error('MCP authorization was superseded; connect again')
    }

    this.fences.set(binding, { epoch, key: scope.key, at: Date.now() })
    const older: McpRuntimeScope[] = []
    for (const entry of this.entries.values()) {
      if (entry.status.scope.key !== scope.key && entry.binding === binding) {
        older.push(entry.status.scope)
      }
    }
    await Promise.all(
      older.map((item) => this.disconnect(item, 'MCP connection replaced')),
    )
    if (this.fences.get(binding)?.key !== scope.key) {
      throw new Error('MCP authorization was superseded')
    }
  }

  private assertExpected(entry: Entry | undefined, expected: Expectation) {
    if (expected.bootId && expected.bootId !== this.bootId) {
      throw new Error(
        'MCP session lost after server restart. Previous server state and operation outcomes may be unknown.',
      )
    }
    if (
      expected.generation
      && expected.generation !== entry?.status.generation
    ) {
      throw new Error(
        'MCP connection generation changed. Previous server state is unavailable.',
      )
    }
  }

  async connect(
    scope: McpRuntimeScope,
    connection: McpConnection,
    expected: Expectation = {},
  ) {
    if (this.shuttingDown) {
      throw new Error('MCP service is shutting down')
    }

    this.pruneRetired()

    if (this.retired.has(scope.key)) {
      throw new Error('MCP connection was revoked')
    }

    this.assertExpected(this.entries.get(scope.key), expected)
    await this.fenceScope(scope)

    if (this.shuttingDown) {
      throw new Error('MCP service is shutting down')
    }
    if (this.retired.has(scope.key)) {
      throw new Error('MCP connection was revoked')
    }

    const existing = this.entries.get(scope.key)
    this.assertExpected(existing, expected)
    const fingerprint = createHash('sha256')
      .update(JSON.stringify({ scope, connection }))
      .digest('hex')

    if (existing) {
      await this.checkToolkit(existing)
      if (existing.fingerprint !== fingerprint) {
        throw new Error('MCP configuration changed; connect again')
      }
      await existing.connecting
      if (existing.status.state !== 'connected') {
        throw new Error(
          existing.status.reason
            ?? 'MCP session lost. Previous server state is unavailable.',
        )
      }
      return this.view(existing)
    }

    let active = 0
    for (const entry of this.entries.values()) {
      if (entry.status.state !== 'lost' && entry.status.state !== 'closed') {
        active++
      }
    }
    if (active >= this.maxConnections) {
      throw new Error(
        'MCP connection capacity reached. Try again after an existing connection closes.',
      )
    }

    const entry: Entry = {
      binding: this.binding(scope),
      status: {
        scope: { ...scope },
        bootId: this.bootId,
        generation: randomUUID(),
        state: 'connecting',
        stderr: '',
      },
      fingerprint,
      toolkitBinding: connection.toolkitBinding,
      connecting: Promise.resolve(),
      queue: Promise.resolve(),
      touchedAt: Date.now(),
      catalogChanges: 0,
      diagnostics: new McpDiagnostics(connection),
      startup: new AbortController(),
    }

    this.entries.set(scope.key, entry)
    entry.connecting = this.start(entry, connection)
    await entry.connecting

    if (entry.status.state !== 'connected') {
      throw new Error(
        entry.status.reason ?? 'MCP connection revoked during startup',
      )
    }

    return this.view(entry)
  }

  private async start(entry: Entry, connection: McpConnection) {
    try {
      const { client, transport } = await connectExternalClient(
        connection,
        (chunk) => {
          entry.diagnostics.append(chunk)
          entry.status.stderr = entry.diagnostics.stderr
        },
        entry.startup.signal,
      )
      entry.client = client
      entry.status.initialization = initializationContext(client)
      entry.status.catalogStale = true
      client.setNotificationHandler(ToolListChangedNotificationSchema, () => {
        entry.catalogChanges++
        entry.status.catalogStale = true
      })
      if (entry.status.state !== 'connecting') {
        await client.close()
        return
      }

      client.onclose = () => {
        markLost(entry, 'MCP process or connection exited. Analysis state was lost.')
      }

      client.onerror = (error) => {
        if (entry.status.state !== 'connected') return
        if (httpSessionExpired(client, error)) {
          markLost(entry,
            'The remote MCP session expired. Previous server state is unavailable.')
          void client.close().catch(() => {})
          return
        }
        // SDK errors include nonfatal late responses and notification failures.
        // Transport closure and operation timeouts own session teardown.
        entry.diagnostic = entry.diagnostics
          .redact(error.message)
          .slice(0, DIAGNOSTIC_CHARS)
        entry.status.reason = `Last MCP diagnostic: ${entry.diagnostic}`
      }

      entry.status.transport = transport
      entry.status.state = 'connected'
    } catch (error) {
      await entry.client?.close().catch(() => {})
      entry.status.state = 'lost'
      entry.status.reason = entry.diagnostics.redact(
        error instanceof Error ? error.message : 'MCP startup failed',
      )
      // Keep credential-bearing upstream causes out of diagnostics
      throw new McpStartupError(entry.status.reason, entry.status.stderr)
    }
  }

  private view(entry: Entry): McpRuntimeStatus {
    return { ...entry.status, scope: { ...entry.status.scope } }
  }

  private assertScope(entry: Entry | undefined, scope: McpRuntimeScope) {
    if (entry && !sameRuntimeScope(entry.status.scope, scope)) {
      throw new Error('MCP connection scope mismatch')
    }
  }

  status(scope: McpRuntimeScope): McpRuntimeStatus | null {
    const entry = this.entries.get(scope.key)
    if (!entry) return null
    this.assertScope(entry, scope)
    return this.view(entry)
  }

  list(): McpRuntimeStatus[] {
    return [...this.entries.values()].map((entry) => this.view(entry))
  }

  private async checkToolkit(entry: Entry) {
    try {
      await assertToolkitRevision(entry.toolkitBinding)
    } catch (cause) {
      await this.disconnect(
        entry.status.scope,
        'Toolkit manifest changed or became unavailable',
      )
      throw cause
    }
  }

  /** Inspects the existing analysis client without replacing its process. */
  async catalog(scope: McpRuntimeScope, expected: Expectation) {
    const entry = this.entries.get(scope.key)

    this.assertExpected(entry, expected)
    this.assertScope(entry, scope)
    if (!entry) {
      throw new Error('MCP connection missing; connect again')
    }

    const operation = entry.queue
      .catch(() => {})
      .then(async () => {
        if (entry.status.state !== 'connected' || !entry.client) {
          throw new Error('MCP session unavailable; connect again')
        }
        await this.checkToolkit(entry)
        const authorizationExpired = expected.expiresAt !== undefined
          && expected.expiresAt < Date.now()
        if (authorizationExpired) {
          throw new Error('MCP catalog authorization expired while queued')
        }
        const changeToken = entry.catalogChanges
        const tools = await discoverTools(entry.client)
        if (entry.status.state !== 'connected') {
          throw new Error('MCP catalog connection revoked')
        }
        if (entry.catalogChanges !== changeToken) {
          throw new Error('MCP catalog changed during discovery; refresh again')
        }
        return { tools, changeToken }
      })

    entry.queue = operation

    return operation
  }

  acknowledgeCatalog(
    scope: McpRuntimeScope,
    expected: Expectation,
    changeToken: number,
  ) {
    const entry = this.entries.get(scope.key)
    this.assertExpected(entry, expected)
    this.assertScope(entry, scope)
    if (!entry) return
    if (entry.catalogChanges === changeToken) entry.status.catalogStale = false
  }

  /** Serializes dispatch and checks authorization scope again after queueing. */
  async call(
    scope: McpRuntimeScope,
    name: string,
    args: Record<string, unknown>,
    expected: Expectation,
    signal?: AbortSignal,
    options?: {
      timeout: number
      maxTotalTimeout: number
      onprogress?: (progress: McpProgress) => void
      ondispatch?: () => void
      protocol?: McpProtocolRequest
    },
  ) {
    const entry = this.entries.get(scope.key)
    this.assertExpected(entry, expected)
    this.assertScope(entry, scope)
    if (!entry) throw new Error('MCP connection missing; connect again')

    const operation = entry.queue
      .catch(() => {})
      .then(async () => {
        if (entry.status.state !== 'connected' || !entry.client) {
          throw new Error('MCP session unavailable; connect again')
        }
        signal?.throwIfAborted()
        await this.checkToolkit(entry)
        const authorizationExpired = expected.expiresAt !== undefined
          && expected.expiresAt < Date.now()
        if (authorizationExpired) {
          throw new Error('MCP authorization expired while queued')
        }

        options?.ondispatch?.()
        const result = options?.protocol
          ? {
            ...(await requestProtocol(entry.client, options.protocol, {
              signal,
              timeout: options.timeout,
              maxTotalTimeout: options.maxTotalTimeout,
              resetTimeoutOnProgress: true,
              onprogress: options.onprogress,
            })),
            content: [],
          }
          : await entry.client.callTool({ name, arguments: args }, undefined, {
            signal,
            timeout: options?.timeout,
            maxTotalTimeout: options?.maxTotalTimeout,
            resetTimeoutOnProgress: !!options,
            onprogress: options?.onprogress,
          })

        if (entry.status.state !== 'connected') {
          throw new Error(
            'MCP connection revoked during execution; outcome may be unknown',
          )
        }

        return mcpResult(result, {
          serverId: scope.serverId,
          name,
          generation: entry.status.generation,
        })
      })
    entry.queue = operation
    return operation
  }

  /** Rejects queued work while protocol cancellation has a bounded cleanup grace. */
  quiesce(scope: McpRuntimeScope, reason: string) {
    const entry = this.entries.get(scope.key)
    if (!entry) return
    this.assertScope(entry, scope)
    entry.status.state = 'closing'
    entry.status.reason = reason
  }

  async disconnect(
    scope: McpRuntimeScope,
    reason = 'MCP connection disconnected',
    closeTimeoutMs?: number,
  ) {
    this.retired.set(scope.key, Date.now())
    const entry = this.entries.get(scope.key)
    if (!entry) return
    this.assertScope(entry, scope)
    entry.status.state = 'closing'
    entry.status.reason = reason
    entry.startup.abort(new Error(reason))
    await entry.connecting.catch(() => {})
    if (entry.client) await closeClient(entry.client, closeTimeoutMs)
    entry.status.state = 'closed'
    this.entries.delete(scope.key)
  }

  async disconnectSessions(sessionIds: string[]) {
    const sessions = new Set(sessionIds)
    const scopes: McpRuntimeScope[] = []
    for (const entry of this.entries.values()) {
      if (sessions.has(entry.status.scope.sessionId)) {
        scopes.push(entry.status.scope)
      }
    }
    await Promise.all(
      scopes.map((scope) => this.disconnect(scope, 'Workspace authority changed')),
    )
  }

  hasActivity(sessionId: string) {
    for (const entry of this.entries.values()) {
      const active = entry.status.state === 'connecting'
        || entry.status.state === 'closing'
      if (entry.status.scope.sessionId === sessionId && active) return true
    }
    return false
  }

  async close(timeoutMs = 2_000) {
    this.shuttingDown = true
    const scopes = [...this.entries.values()].map(
      (entry) => entry.status.scope,
    )
    const results = await Promise.allSettled(
      scopes.map((scope) => this.disconnect(scope, 'Server shutting down', timeoutMs)),
    )
    const failures = results.filter((result) => result.status === 'rejected')
    if (failures.length) {
      throw new AggregateError(
        failures.map((result) => result.reason),
        'MCP shutdown cleanup failed',
      )
    }
  }

  private pruneRetired() {
    const cutoff = Date.now() - 60_000
    for (const [key, entry] of this.entries) {
      if (entry.status.state === 'lost' && entry.touchedAt < cutoff) {
        this.entries.delete(key)
      }
    }
    const activeBindings = new Set<string>()
    for (const entry of this.entries.values()) {
      activeBindings.add(entry.binding)
    }
    for (const [binding, fence] of this.fences) {
      if (fence.at < cutoff && !activeBindings.has(binding)) {
        this.fences.delete(binding)
      }
    }
    for (const [key, timestamp] of this.retired) {
      if (timestamp < cutoff) this.retired.delete(key)
    }
  }
}

function markLost(entry: Entry, reason: string) {
  if (entry.status.state !== 'connected') return
  const detail = entry.diagnostic ? ` Last MCP diagnostic: ${entry.diagnostic}` : ''
  entry.touchedAt = Date.now()
  entry.status.state = 'lost'
  entry.status.reason = reason + detail
}

/** A session-scoped HTTP 404 ends the old session without retrying its request. */
function httpSessionExpired(client: Client, error: Error) {
  const transport = client.transport
  return transport instanceof StreamableHTTPClientTransport
    && !!transport.sessionId
    && error instanceof StreamableHTTPError
    && error.code === 404
}

/** Closes an MCP client within an optional shutdown budget so slow remotes cannot stall exit. */
async function closeClient(client: Client, timeoutMs?: number) {
  const closing = client.close()
  if (timeoutMs === undefined) {
    await closing
    return
  }
  void closing.catch(() => {})
  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    await Promise.race([
      closing,
      new Promise<void>((resolve) => {
        timer = setTimeout(resolve, timeoutMs)
        timer.unref?.()
      }),
    ])
  } finally {
    clearTimeout(timer)
  }
}

export const mcpRegistry = new McpRegistry()
