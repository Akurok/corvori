import { mcpConnectionSchema } from '@cv/core/types'
import type {
  McpRuntimeScope,
  McpRuntimeStatus,
  McpServer,
} from '@cv/core/types'

import type { Id } from '../../_generated/dataModel'
import { ToolError } from '../../errors'
import { sidecarUrl } from '../sidecar'
import { sidecarRequest } from '../sidecarTransport'

export type RuntimeAuthorization = {
  runtimeId: Id<'mcpRuntimes'>
  scope: McpRuntimeScope
  bootId?: string
  generation?: string
  expiresAt: number
}

export type McpConnected = (
  runtimeId: Id<'mcpRuntimes'>,
  key: string,
  bootId: string,
  generation: string,
  initialization?: string,
) => Promise<boolean>

export type McpFailed = (
  runtimeId: Id<'mcpRuntimes'>,
  key: string,
  reason: string,
  startupStderr?: string,
) => Promise<void>

type Callbacks = { connected?: McpConnected; failed?: McpFailed }

class McpStartupError extends ToolError {
  constructor(
    message: string,
    readonly stderr: string,
  ) {
    super(message)
  }
}

export function getSidecarUrl(path: string, root = sidecarUrl()) {
  return new URL(path, root).toString()
}

export async function externalRequest<T>(
  path: string,
  body: unknown,
  signal?: AbortSignal,
): Promise<T> {
  const response = await fetch(
    getSidecarUrl(path),
    sidecarRequest({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal,
    }),
  )
  const data = (await response.json()) as T & {
    error?: string
    startupStderr?: string
  }
  if (!response.ok || data.error) {
    const message = data.error ?? `HTTP ${response.status}`
    if (typeof data.startupStderr === 'string') {
      throw new McpStartupError(message, data.startupStderr)
    }
    throw new ToolError(message)
  }
  return data
}

/** Accepts a connected generation only while the backend still authorizes its runtime. */
export async function connectMcpRuntime(
  server: McpServer,
  runtime: RuntimeAuthorization,
  callbacks: Callbacks,
  signal?: AbortSignal,
) {
  let status: McpRuntimeStatus
  try {
    status = await externalRequest<McpRuntimeStatus>(
      '/mcp-ext/connect',
      { ...runtime, connection: mcpConnectionSchema.parse(server) },
      signal,
    )
  } catch (error) {
    await callbacks.failed?.(
      runtime.runtimeId,
      runtime.scope.key,
      error instanceof Error ? error.message : 'MCP connection lost',
      error instanceof McpStartupError ? error.stderr : undefined,
    )
    if (server.toolkitId && !signal?.aborted) {
      const reason = error instanceof Error ? error.message : 'Connection lost'
      throw new ToolError(
        `MCP server startup failed. ${reason} Reconnect this session in Toolkits settings after fixing the cause.`,
      )
    }
    if (error instanceof McpStartupError) throw new ToolError(error.message)
    throw error
  }
  const accepted = await callbacks.connected?.(
    runtime.runtimeId,
    runtime.scope.key,
    status.bootId,
    status.generation,
    status.initialization,
  )
  if (!accepted) {
    await externalRequest('/mcp-ext/disconnect', {
      scope: runtime.scope,
    }).catch(() => {})
    throw new ToolError('MCP execution was revoked during connection')
  }
  return status
}
