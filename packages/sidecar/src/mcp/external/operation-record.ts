import type { McpRuntimeScope } from '@cv/core/types'
import type { McpOperationStatus } from '@cv/core/types/mcp-operation'
import { createHash } from 'node:crypto'

import type { OperationStart } from './operation'
import type { OperationRecord } from './operation-store'

export function operationFingerprint(input: OperationStart) {
  return createHash('sha256')
    .update(
      JSON.stringify({
        scope: input.scope,
        protocol: input.protocol,
        bootId: input.bootId,
        generation: input.generation,
        name: input.name,
        args: input.args,
        requestTimeoutMs: input.requestTimeoutMs,
        maxTotalTimeoutMs: input.maxTotalTimeoutMs,
        deadlineAt: input.deadlineAt,
      }),
    )
    .digest('hex')
}

/** Compares two MCP runtime scopes field-by-field without JSON serialization. */
export function sameRuntimeScope(
  left: McpRuntimeScope,
  right: McpRuntimeScope,
): boolean {
  return (
    left.key === right.key
    && left.ownerId === right.ownerId
    && left.sessionId === right.sessionId
    && left.agentId === right.agentId
    && left.serverId === right.serverId
    && left.revision === right.revision
    && left.epoch === right.epoch
  )
}

export function assertOperationScope(
  record: OperationRecord,
  scope: McpRuntimeScope,
) {
  if (!sameRuntimeScope(record.scope, scope)) {
    throw new Error('MCP operation scope mismatch')
  }
}

export function operationView(record: OperationRecord): McpOperationStatus {
  const {
    scope: _scope,
    fingerprint: _fingerprint,
    updatedAt: _updatedAt,
    progress,
    ...status
  } = record
  return progress ? { ...status, progress: { ...progress } } : { ...status }
}

/** Bounds transport diagnostics and marks shortened output explicitly. */
export function operationDiagnostic(error: unknown) {
  const text = error instanceof Error ? error.message : 'MCP operation failed'
  return text.length <= 8192
    ? text
    : text.slice(0, 8192) + '\n[diagnostic shortened]'
}
