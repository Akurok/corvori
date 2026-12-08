import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import type { MutationCtx } from '@cv/convex/_generated/server'
import { error } from '@cv/convex/errors'
import type { McpPathBindingArgs, McpReserveArgs } from '@cv/convex/validators/mcpOperations'
import * as ToolNames from '@cv/core/tool-names'
import { mcpOperationTimeouts } from '@cv/core/types/mcp-operation'

import {
  getProcessingSegmentRow,
  patchSegmentParts,
} from '../../messageContents'
import type { RunningStream } from '../../stream/types'
import { assignName, findName } from '../brokerNames'
import { _getExecution } from '../servers'
import { assertSameInvocation, requireExecution } from './access'
import { operationPart } from './parts'

type Authorization = NonNullable<Awaited<ReturnType<typeof _getExecution>>>

export async function bindPaths(ctx: MutationCtx, args: McpPathBindingArgs) {
  const stream = await requireExecution(ctx, args)
  const row = await getProcessingSegmentRow(ctx, stream)
  if (!row || row.messageId !== args.messageId) {
    error('MCP output message changed', 409)
  }
  const bindings = row.pathApprovalBindings ?? []
  const bound = bindings.find(({ toolCallId }) =>
    toolCallId === args.toolCallId
  )
  if (bound && bound.fingerprint !== args.fingerprint) {
    error('Paths changed after approval. Submit a new tool call.', 409)
  }
  if (bound || !args.create) return
  await ctx.db.patch(row._id, {
    pathApprovalBindings: [...bindings, {
      toolCallId: args.toolCallId,
      fingerprint: args.fingerprint,
    }],
  })
}

/** Reserves and checkpoints an invocation before any sidecar dispatch. */
export async function reserve(ctx: MutationCtx, args: McpReserveArgs) {
  const stream = await requireExecution(ctx, args)
  const row = await getProcessingSegmentRow(ctx, stream)
  if (!row || row.messageId !== args.messageId) {
    error('MCP output message changed', 409)
  }

  const previous = await ctx.db
    .query('mcpOperations')
    .withIndex('by_contentId_toolCallId', (q) =>
      q.eq('contentId', row._id).eq('toolCallId', args.toolCallId),
    )
    .unique()
  if (previous) {
    assertSameInvocation(previous, args)
    if (previous.scope.key !== args.key)
      error('MCP operation connection was replaced; previous outcome may be unknown', 409) // prettier-ignore
    return previous
  }

  const live = await authorize(ctx, stream, args)
  const id = await ctx.db.insert('mcpOperations', fields(stream, row._id, args, live)) // prettier-ignore
  await ctx.db.patch(id, {
    display: {
      server: await assignName(
        ctx,
        stream.sessionId,
        'server',
        live.server.recordId!,
        live.server.label || 'MCP server',
      ),
      name: args.input ? JSON.parse(args.input).tool : args.toolName,
      output: await assignName(ctx, stream.sessionId, 'output', id, 'output'),
    },
  })
  const operation = (await ctx.db.get(id))!
  await checkpoint(ctx, row, operation)

  return operation
}

async function authorize(
  ctx: MutationCtx,
  stream: RunningStream,
  args: McpReserveArgs,
) {
  const waiting = await ctx.db
    .query('mcpOperations')
    .withIndex('by_streamId_delivered', (q) =>
      q.eq('streamId', stream._id).eq('delivered', false),
    )
    .take(64)
  if (waiting.length >= 64) {
    error('MCP pending-operation capacity reached for this turn', 409)
  }

  const live = await _getExecution(ctx, {
    ...args,
    agentId: stream.agentId,
    sessionId: stream.sessionId,
    toolName: args.protocolMethod ? undefined : args.toolName,
  })

  if (!live) {
    error('MCP execution revoked', 403)
  }
  if (live.runtime.runtimeId !== args.runtimeId) {
    error('MCP connection replaced', 409)
  }
  if (live.runtime.scope.key !== args.key) {
    error('MCP connection replaced', 409)
  }
  if (live.runtime.bootId !== args.bootId) {
    error('MCP connection generation changed', 409)
  }
  if (live.runtime.generation !== args.connectionGeneration) {
    error('MCP connection generation changed', 409)
  }

  if (args.protocolMethod) {
    assertProtocolIdentity(args)
    return live
  }

  const tool = live.server.tools?.find((tool) => tool.name === args.toolName)

  if (args.catalogToolId) {
    const target = await ctx.db.get(args.catalogToolId)
    if (
      !target ||
      target.catalogId !== live.server.catalogId ||
      target.name !== args.toolName
    ) {
      error('MCP catalog target is stale; search again', 409)
    }

    const input = JSON.parse(args.input ?? '{}')
    const binding = await findName(ctx, stream.sessionId, 'tool', input.tool)
    const matchesTarget =
      binding?.target === target._id &&
      JSON.stringify(input.arguments) === args.args
    if (!matchesTarget || args.name !== ToolNames.CALL_MCP_TOOL_NAME)
      error('MCP broker invocation target changed', 409)
  }

  if (live.readOnly && tool?.allowInReadOnly === false) {
    error('This external tool is not allowed in read-only mode.', 403)
  }

  return live
}

function fields(
  stream: RunningStream,
  contentId: Id<'messageContents'>,
  args: McpReserveArgs,
  live: Authorization,
) {
  return {
    ownerId: live.runtime.scope.ownerId as Id<'users'>,
    sessionId: stream.sessionId,
    agentId: stream.agentId,
    streamId: stream._id,
    messageId: args.messageId,
    contentId,
    name: args.name,
    toolName: args.toolName,
    protocolMethod: args.protocolMethod,
    toolCallId: args.toolCallId,
    args: args.args,
    dispatchArgs: args.dispatchArgs,
    input: args.input,
    catalogToolId: args.catalogToolId,
    runtimeId: args.runtimeId,
    scope: live.runtime.scope,
    bootId: args.bootId,
    generation: args.connectionGeneration,
    ...mcpOperationTimeouts(live.server),
    state: 'running' as const,
    delivered: false,
    acknowledged: false,
    updatedAt: Date.now(),
  }
}

async function checkpoint(
  ctx: MutationCtx,
  row: Doc<'messageContents'>,
  operation: Doc<'mcpOperations'>,
) {
  const parts = [...row.parts]
  const index = parts.findIndex(
    (part) =>
      (part as { toolCallId?: string })?.toolCallId === operation.toolCallId,
  )
  if (index < 0) parts.push(operationPart(operation))
  else parts[index] = operationPart(operation, parts[index])
  await patchSegmentParts(ctx, row.messageId, row, parts)
}

function assertProtocolIdentity(args: McpReserveArgs) {
  const methodIdentityChanged =
    args.name !== ToolNames.MCP_PROTOCOL_TOOL_NAME ||
    args.toolName !== args.protocolMethod
  if (methodIdentityChanged)
    error('MCP protocol operation identity changed', 409)
  const request = JSON.parse(args.args)
  if (request.method !== args.protocolMethod)
    error('MCP protocol operation arguments changed', 409)
  const mixedBrokerIdentity = args.catalogToolId || args.input
  if (mixedBrokerIdentity)
    error('MCP protocol operation arguments changed', 409)
}
