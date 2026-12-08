import * as ToolNames from '@cv/core/tool-names'
import {
  type McpBrokerCall,
  type McpBrokerSearch,
  mcpBrokerCallSchema,
  mcpBrokerSearchSchema,
} from '@cv/core/types/mcp-catalog'
import { TOOL_DESCRIPTIONS } from '@cv/core/types/tool-descriptions'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import { ToolError } from '../../errors'
import { createExternalMcpTool } from './mcp'
import {
  includeExactInputSchema,
  readMcpBrokerDefinition,
} from './mcpBrokerDefinition'
import { createMcpDefinitionReader } from './mcpDefinition'
import type { McpOperationContext } from './mcpOperation'
import { mcpToModelOutput } from './mcpOutput'

type ExternalParameters = Parameters<typeof createExternalMcpTool>

export type McpBrokerContext = {
  operation: McpOperationContext
  current: (
    serverKey: string,
    toolName?: string,
  ) => ReturnType<NonNullable<ExternalParameters[2]>>
  connected?: ExternalParameters[3]
  approvals?: ExternalParameters[4]
  failed?: ExternalParameters[5]
}

type BrokerContext = McpBrokerContext & {
  readDefinition: ReturnType<typeof createMcpDefinitionReader>
  catalogLoads: Map<string, Promise<void>>
}

/** Exposes two stable schemas while target definitions and authorization remain live. */
export async function createMcpBrokerTools(context: McpBrokerContext) {
  const { tool } = await import('ai')
  const broker: BrokerContext = {
    ...context,
    readDefinition: createMcpDefinitionReader(
      context.operation.ctx,
      context.operation.execution,
    ),
    catalogLoads: new Map(),
  }

  return {
    [ToolNames.SEARCH_MCP_TOOLS_NAME]: tool({
      description: TOOL_DESCRIPTIONS[ToolNames.SEARCH_MCP_TOOLS_NAME],
      inputSchema: mcpBrokerSearchSchema,
      toModelOutput: (options) => mcpToModelOutput(options),
      execute: (input) => searchTools(broker, input),
    }),
    [ToolNames.CALL_MCP_TOOL_NAME]: tool({
      toModelOutput: (options) =>
        mcpToModelOutput(
          options,
          context.operation.omitMedia,
          context.operation.canReadOutput,
        ),
      description: TOOL_DESCRIPTIONS[ToolNames.CALL_MCP_TOOL_NAME],
      inputSchema: mcpBrokerCallSchema,
      needsApproval: async (input, options) => {
        const target = await targetTool(broker, input)
        return typeof target.needsApproval === 'function'
          ? target.needsApproval(input.arguments, options)
          : !!target.needsApproval
      },
      execute: async (input, options) => {
        const target = await targetTool(broker, input)
        return target.execute!(input.arguments, options)
      },
    }),
  }
}

async function targetTool(context: BrokerContext, input: McpBrokerCall) {
  const target = await resolveCallTarget(context, input.tool)
  const definition = await context.readDefinition(target.tool)
  if (definition.diagnostic) throw new ToolError(definition.diagnostic)

  await validateArguments(definition.inputSchema, input)

  return createExternalMcpTool(
    {
      name: ToolNames.CALL_MCP_TOOL_NAME,
      serverId: target.server.id,
      toolName: target.tool.name,
      description: definition.description,
      inputSchema: definition.inputSchema,
    },
    [],
    () => context.current(target.server.id, target.tool.name),
    context.connected,
    context.approvals,
    context.failed,
    {
      ...context.operation,
      catalogToolId: target.tool._id,
      broker: input,
    },
  )
}

async function resolveCallTarget(context: BrokerContext, tool: string) {
  const { ctx, execution } = context.operation
  const bound = await ctx.runQuery(internal.mcpBroker._target, {
    ...execution,
    tool,
  })
  if (bound) return bound

  const separator = tool.indexOf('.')
  if (separator <= 0 || separator === tool.length - 1) {
    throw new ToolError(
      `Unknown MCP tool name ${JSON.stringify(tool)}. ` +
        'Use server.tool or copy the name returned by search_mcp_tools.',
    )
  }
  const server = await discoverServer(context, tool.slice(0, separator))
  return ctx.runMutation(internal.mcpBroker._bindQualifiedTool, {
    ...execution,
    tool,
    serverId: server.recordId as Id<'mcpServers'>,
    nativeName: tool.slice(separator + 1),
  })
}

async function discoverServer(context: BrokerContext, name: string) {
  const { ctx, execution } = context.operation
  const { ensureToolkitCatalog } = await import('./toolkitCatalog')
  const server = await ctx.runMutation(internal.mcpBroker._selectServer, {
    ...execution,
    server: name,
  })
  const { recordId } = server
  let pending = context.catalogLoads.get(recordId)
  if (!pending) {
    pending = ensureToolkitCatalog(context, recordId).finally(() => {
      context.catalogLoads.delete(recordId)
    })
    context.catalogLoads.set(recordId, pending)
  }
  await pending
  return server
}

async function searchTools(context: BrokerContext, input: McpBrokerSearch) {
  const { ctx, execution } = context.operation

  if (!input.tool) {
    const server = input.server
      ? await discoverServer(context, input.server)
      : undefined
    const page = await ctx.runMutation(internal.mcpBroker._search, {
      ...execution,
      query: input.query,
      server: server?.name,
      cursor: input.cursor,
      limit: input.limit,
    })
    return includeExactInputSchema(
      context.operation,
      input,
      page,
      context.readDefinition,
    )
  }

  return readMcpBrokerDefinition(
    context.operation,
    input,
    context.readDefinition,
  )
}

async function validateArguments(schema: string, input: McpBrokerCall) {
  const { mcpInputValidator } = await import('@cv/core/mcp-schema-validation')
  const validate = mcpInputValidator(schema)
  const result = validate(input.arguments)
  if (result.valid) return

  const lookup = `search_mcp_tools({tool: ${JSON.stringify(input.tool)}})`
  throw new ToolError(
    `MCP arguments rejected: ${result.errorMessage}. ` +
      `Use ${lookup} for the input schema.`,
  )
}
