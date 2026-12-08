import * as ToolNames from '@cv/core/tool-names'
import { mcpOutputReadSchema, mcpProtocolApprovalKey, mcpProtocolBrokerSchema, type McpProtocolRequest, mcpProtocolRequestSchema } from '@cv/core/types/mcp-protocol'
import { TOOL_DESCRIPTIONS } from '@cv/core/types/tool-descriptions'

import { internal } from '../../_generated/api'
import { ToolError } from '../../errors'
import { isToolAutoApproved } from '../../lib/tool/approval'
import { bindPathArguments, prepareMcpArguments } from './mcpArguments'
import type { McpBrokerContext } from './mcpBroker'
import { connectMcpRuntime } from './mcpConnection'
import { executeMcpOperation, existingMcpOperation, findMcpOperation } from './mcpOperation'
import { mcpToModelOutput } from './mcpOutput'

type Input = McpProtocolRequest & { server: string }

/** Uses session runtimes and durable operation identity for every protocol request. */
export async function createMcpProtocolTools(context: McpBrokerContext) {
  const { tool } = await import('ai')
  return {
    [ToolNames.MCP_PROTOCOL_TOOL_NAME]: tool({
      description: TOOL_DESCRIPTIONS[ToolNames.MCP_PROTOCOL_TOOL_NAME],
      inputSchema: mcpProtocolBrokerSchema,
      toModelOutput: (options) =>
        mcpToModelOutput(
          options,
          context.operation.omitMedia,
          context.operation.canReadOutput,
        ),
      needsApproval: async (input, { toolCallId }) => {
        const server = await protocolServer(context, input)
        const previous = await findMcpOperation(
          context.operation,
          invocation(server.id, input, toolCallId),
        )
        if (previous) return false
        const prepared = await prepareProtocol(context, input, server)
        if (server.transport !== 'stdio') return false
        // The available set already enforces live toolkit selection.
        if (server.toolkitId) return false
        const needsApproval = !isToolAutoApproved(
          mcpProtocolApprovalKey(input, server.recordId!)!,
          input,
          await context.approvals?.(),
        )
        await bindProtocol(context, input, server, prepared, toolCallId,
          needsApproval)
        return needsApproval
      },
      execute: async (input, { toolCallId, abortSignal }) => {
        const server = await protocolServer(context, input)
        const call = invocation(server.id, input, toolCallId)
        const existing = await existingMcpOperation(context.operation, {
          ...call,
          signal: abortSignal,
        })
        if (existing) return existing.output
        const live = await context.current(server.id)
        if (!live) throw new ToolError('MCP protocol access revoked')
        if (!live.runtime) throw new ToolError('MCP runtime unavailable')
        const prepared = await prepareProtocol(context, input, live.server) // dprint-ignore
        await bindProtocol(context, input, live.server, prepared, toolCallId, false)
        const status = await connectMcpRuntime(
          live.server,
          live.runtime,
          context,
          abortSignal,
        )
        return executeMcpOperation(context.operation, {
          ...call,
          dispatchArgs: prepared.args,
          runtime: live.runtime,
          bootId: status.bootId,
          generation: status.generation,
          signal: abortSignal,
        })
      },
    }),
    [ToolNames.READ_MCP_OUTPUT_TOOL_NAME]: tool({
      description: TOOL_DESCRIPTIONS[ToolNames.READ_MCP_OUTPUT_TOOL_NAME],
      inputSchema: mcpOutputReadSchema,
      execute: async (input) => {
        const { readMcpOutput } = await import('../mcp/outputActions')
        return readMcpOutput(
          context.operation.ctx,
          context.operation.execution,
          input,
        )
      },
    }),
  }
}

type ProtocolServer = Awaited<ReturnType<typeof protocolServer>>

async function prepareProtocol(
  context: McpBrokerContext,
  input: Input,
  server: ProtocolServer,
) {
  const { server: _server, ...request } = input
  if (request.method !== 'get_prompt' && request.method !== 'read_resource') {
    return { args: request, authority: [] }
  }

  const resource = request.method === 'read_resource'
  const prepared = await prepareMcpArguments(
    context.operation,
    server,
    resource ? request.uri : request.arguments,
    { resource, allowedPaths: (await context.approvals?.())?.paths },
  )
  const args = resource
    ? { ...request, uri: prepared.args }
    : { ...request, arguments: prepared.args }
  return { ...prepared, args: mcpProtocolRequestSchema.parse(args) }
}

function bindProtocol(
  context: McpBrokerContext,
  input: Input,
  server: ProtocolServer,
  prepared: Awaited<ReturnType<typeof prepareProtocol>>,
  toolCallId: string,
  create: boolean,
) {
  return bindPathArguments(context.operation, {
    ...prepared,
    input,
    toolCallId,
    target: [server.recordId, input.method],
  }, create)
}

function invocation(serverKey: string, input: Input, toolCallId: string) {
  const { server: _server, ...args } = input
  return {
    serverKey,
    name: ToolNames.MCP_PROTOCOL_TOOL_NAME,
    toolName: input.method,
    protocolMethod: input.method,
    args,
    toolCallId,
  }
}

async function protocolServer(context: McpBrokerContext, input: Input) {
  return context.operation.ctx.runQuery(internal.mcpBroker._server, {
    ...context.operation.execution,
    server: input.server,
  })
}
