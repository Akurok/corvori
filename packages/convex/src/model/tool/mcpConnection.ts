import { mcpConnectionSchema } from '@cv/core/types'
import { mapToolkitLaunchValues, toolkitLaunchValues } from '@cv/core/types/toolkit'
import { isScopedPath } from '@cv/core/workspace/scoped-path'
import type {
  McpRuntimeScope,
  McpRuntimeStatus,
  McpServer,
} from '@cv/core/types'

import type { Id } from '../../_generated/dataModel'
import { ToolError } from '../../errors'
import { sidecarUrl } from '../sidecar'
import { sidecarRequest } from '../sidecarTransport'
import type { McpOperationContext } from './mcpOperation'
import { resolveScopedArguments } from './scopedArguments'

export type RuntimeAuthorization = {
  runtimeId: Id<'mcpRuntimes'>
  scope: McpRuntimeScope
  bootId?: string
  generation?: string
  recoveryReason?: string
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

type Callbacks = {
  connected?: McpConnected
  failed?: McpFailed
  operation?: McpOperationContext
}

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
  const connection = mcpConnectionSchema.parse(
    await resolveLaunchAliases(server, callbacks.operation),
  )
  let status: McpRuntimeStatus
  try {
    status = await externalRequest<McpRuntimeStatus>(
      '/mcp-ext/connect',
      { ...runtime, connection },
      signal,
    )
  } catch (error) {
    if (signal?.aborted) throw error
    const reason = error instanceof Error ? error.message : 'MCP connection unavailable'
    // A transport failure can leave the existing connection and its work intact.
    if (error instanceof ToolError) {
      await callbacks.failed?.(
        runtime.runtimeId,
        runtime.scope.key,
        reason,
        error instanceof McpStartupError ? error.stderr : undefined,
      )
    }
    if (!runtime.bootId) {
      const settings = server.toolkitId ? 'Toolkits settings' : 'Tools settings'
      throw new ToolError(
        `MCP server startup failed. ${reason} Check the server in ${settings}, then try a new call.`,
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
  if (runtime.recoveryReason) {
    const reason = runtime.recoveryReason.slice(0, 512)
    throw new ToolError(
      `MCP opened a fresh connection after losing the previous server state. ${reason} This call was not sent. Rebuild any required server state and verify the outcome of interrupted calls before continuing.`,
    )
  }
  return status
}

async function resolveLaunchAliases(
  server: McpServer,
  operation?: McpOperationContext,
) {
  if (!server.toolkitId || server.transport !== 'stdio') return server
  const aliases = [...new Set(toolkitLaunchValues(server).filter(isScopedPath))]
  if (!aliases.length) return server
  if (!operation) {
    throw new ToolError(
      'Start this server from a chat with the required filesystem roots',
    )
  }
  const resolved = await resolveScopedArguments(operation.ctx,
    operation.execution, aliases)
  const paths = new Map(
    aliases.map((alias, index) => [alias, resolved[index]!.path]),
  )
  return mapToolkitLaunchValues(server, (value) => paths.get(value) ?? value)
}
