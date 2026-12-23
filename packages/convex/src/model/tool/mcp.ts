import { mcpExecutionAlias, mcpToolSelectionKey } from '@cv/core/mcp-tool-selection'
import type { McpServer } from '@cv/core/types'
import { mcpApprovalKey, parseMcpInputSchema } from '@cv/core/types/mcp-catalog'
import { mcpArgumentShape, mcpPathAliases } from '@cv/core/types/mcp-paths'
import type { ToolApprovals } from '@cv/core/types/tools'
import type { ContentBlock } from '@modelcontextprotocol/sdk/types.js'

import { extractErrorMessage, ToolError, toolFailure } from '../../errors'
import { isToolAutoApproved } from '../../lib/tool/approval'
import { sidecarUrl as defaultSidecarUrl } from '../sidecar'
import { sidecarRequest } from '../sidecarTransport'
import type { McpManifestEntry } from './manifest'
import { bindPathArguments, prepareMcpArguments } from './mcpArguments'
import type { McpConnected as Connected, McpFailed as Failed, RuntimeAuthorization } from './mcpConnection'
import { connectMcpRuntime } from './mcpConnection'
import { loadMcpDefinition, type McpDefinitionLoadOptions } from './mcpDefinition'
import { executeMcpOperation, existingMcpOperation, findMcpOperation, type McpOperationContext } from './mcpOperation'
import { mcpToModelOutput } from './mcpOutput'

export { externalRequest, getSidecarUrl } from './mcpConnection'
export type { RuntimeAuthorization } from './mcpConnection'

export function getMcpUrl(sidecarUrl = defaultSidecarUrl()): string {
  const url = new URL(sidecarUrl)
  const pathname = url.pathname.replace(/\/$/, '')
  url.pathname = pathname.endsWith('/mcp') ? pathname : `${pathname}/mcp`
  return url.toString()
}

export async function callMcpTool(
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<string> {
  return sidecarMcpText(await callSidecarMcpTool(name, args, signal))
}

export function sidecarMcpText(content: ContentBlock[]) {
  return content
    .filter((part) => part.type === 'text')
    .map((part) => part.text)
    .join('\n')
}

export async function callSidecarMcpTool(
  name: string,
  args: Record<string, unknown>,
  signal?: AbortSignal,
): Promise<ContentBlock[]> {
  let closeClient: (() => Promise<void>) | undefined

  try {
    const [{ Client }, { StreamableHTTPClientTransport }] = await Promise.all([
      import('@modelcontextprotocol/sdk/client/index.js'),
      import('@modelcontextprotocol/sdk/client/streamableHttp.js'),
    ])

    const client = new Client({ name: 'convex', version: '1.0.0' })
    const transport = new StreamableHTTPClientTransport(new URL(getMcpUrl()), {
      requestInit: sidecarRequest(),
    })

    closeClient = () => client.close()

    await client.connect(transport)

    const result = await client.callTool({ name, arguments: args }, undefined, {
      signal,
    })
    const content = result.content as ContentBlock[]
    if (result.isError) {
      throw new ToolError(sidecarMcpText(content) || 'Tool call failed')
    }
    return content
  } catch (error) {
    // ToolError rethrown here for propagation
    throw error instanceof ToolError
      ? error
      : new ToolError(extractErrorMessage(error))
  } finally {
    try {
      await closeClient?.()
    } catch {
      // Keep the stream alive, no-op
    }
  }
}

async function callExternalMcpTool(
  server: McpServer,
  name: string,
  args: unknown,
  signal?: AbortSignal,
  runtime?: RuntimeAuthorization,
  connected?: Connected,
  failed?: Failed,
  operation?: {
    context: McpOperationContext
    toolCallId: string
    name: string
    dispatchArgs?: unknown
  },
) {
  try {
    if (!runtime || !operation) {
      throw new ToolError(
        'MCP requires an authorized durable session execution',
      )
    }

    const status = await connectMcpRuntime(
      server,
      runtime,
      { connected, failed, operation: operation.context },
      signal,
    )

    return executeMcpOperation(operation.context, {
      runtime,
      bootId: status.bootId,
      generation: status.generation,
      serverKey: server.id,
      toolName: name,
      name: operation.name,
      args,
      dispatchArgs: operation.dispatchArgs,
      toolCallId: operation.toolCallId,
      signal,
    })
  } catch (error) {
    toolFailure(error)
  }
}

export async function createExternalMcpTool(
  entry: McpManifestEntry,
  servers: McpServer[],
  current?: () => Promise<
    {
      server: McpServer
      readOnly: boolean
      runtime?: RuntimeAuthorization
    } | null
  >,
  connected?: Connected,
  approvals?: () => Promise<ToolApprovals | undefined>,
  failed?: Failed,
  operationContext?: McpOperationContext,
  definitionOptions?: McpDefinitionLoadOptions,
) {
  const { tool, jsonSchema } = await import('ai')

  const definition = entry.definitionRef && operationContext
    ? await loadMcpDefinition(
      operationContext.ctx,
      entry.definitionRef,
      operationContext.execution,
      definitionOptions,
    )
    : undefined

  const diagnostic = entry.diagnostic ?? definition?.diagnostic
  if (diagnostic) throw new ToolError(diagnostic)

  const schema = parseMcpInputSchema(
    definition?.inputSchema ?? entry.inputSchema,
  ) as Parameters<typeof jsonSchema>[0]

  const { mcpInputValidator } = await import('@cv/core/mcp-schema-validation')
  const validate = mcpInputValidator(
    definition?.inputSchema ?? entry.inputSchema!,
  )

  const liveServer = async () => current ? current() : undefined

  async function prepare(input: unknown, server: McpServer | undefined) {
    const approvals = await mcpPathApprovals(input)
    const prepared = await prepareMcpArguments(operationContext, server, input, {
      allowedPaths: approvals?.paths,
    })
    const validated = validate(prepared.args)
    if (!validated.valid) throw argumentError(validated.errorMessage)
    return { ...prepared, args: validated.data }
  }

  async function mcpPathApprovals(input: unknown) {
    return mcpPathAliases(input).paths.length ? approvals?.() : undefined
  }

  function argumentError(message: string) {
    const broker = operationContext?.broker
    const guidance = broker
      ? `. Use search_mcp_tools({tool: ${
        JSON.stringify(broker.tool)
      }}) for the input schema.`
      : ''
    return new ToolError(`MCP arguments rejected: ${message}${guidance}`)
  }

  async function bind(
    input: unknown,
    prepared: Awaited<ReturnType<typeof prepare>>,
    server: McpServer | undefined,
    toolCallId: string,
    create: boolean,
  ) {
    if (!operationContext) return
    await bindPathArguments(operationContext, {
      ...prepared,
      input,
      toolCallId,
      target: [
        server?.recordId,
        server?.revision,
        entry.toolName,
        operationContext.catalogToolId,
      ],
    }, create)
  }

  const description = entry.description ?? definition?.description

  return tool({
    description,
    toModelOutput: (options) =>
      mcpToModelOutput(
        options,
        operationContext?.omitMedia,
        operationContext?.canReadOutput,
      ),
    inputSchema: jsonSchema(mcpArgumentShape(schema) as typeof schema, {
      validate: (input) => {
        const { paths, hasEscapes } = mcpPathAliases(input)
        if (hasEscapes || paths.length) return { success: true, value: input }
        const result = validate(input)
        return result.valid
          ? { success: true, value: result.data }
          : {
            success: false,
            error: argumentError(result.errorMessage),
          }
      },
    }),
    needsApproval: async (input, { toolCallId }) => {
      if (operationContext) {
        const existing = await findMcpOperation(operationContext, {
          serverKey: entry.serverId,
          toolName: entry.toolName,
          name: entry.name,
          args: input,
          toolCallId,
        })
        if (existing) return false
      }
      const live = await liveServer()
      if (current && !live) throw new ToolError('MCP tool access revoked')
      const server = live?.server
        ?? servers.find((server) => server.id === entry.serverId)
      const prepared = await prepare(input, server)
      if (server?.transport !== 'stdio') return false
      // Linking and live agent selection authorize toolkit calls
      if (live?.server.toolkitId) return false
      const approvalName = operationContext?.broker
        ? mcpApprovalKey({
          serverId: server.recordId,
          toolId: operationContext.catalogToolId,
        })!
        : mcpToolSelectionKey(server, { name: entry.toolName })
      const needsApproval = !isToolAutoApproved(approvalName, prepared.args,
        await approvals?.())
      await bind(input, prepared, server, toolCallId, needsApproval)
      return needsApproval
    },
    execute: async (args, { abortSignal, toolCallId }) => {
      if (operationContext) {
        const existing = await existingMcpOperation(operationContext, {
          serverKey: entry.serverId,
          toolName: entry.toolName,
          name: entry.name,
          args,
          toolCallId,
          signal: abortSignal,
        })
        if (existing) return existing.output
      }
      const live = await liveServer()
      const server = live?.server
      if (!server) {
        throw new ToolError(
          `The MCP server providing "${
            mcpExecutionAlias(entry.name) ?? entry.name
          }" is no longer configured.`,
        )
      }

      const configuredTool = server.tools?.find(
        (candidate) => candidate.name === entry.toolName,
      )
      if (live?.readOnly && configuredTool?.allowInReadOnly === false) {
        throw new ToolError(
          'This external tool is not allowed in read-only mode.',
        )
      }

      if (current && !configuredTool) {
        throw new ToolError('This external tool is no longer configured.')
      }

      const prepared = await prepare(args, server)
      await bind(args, prepared, server, toolCallId, false)

      return callExternalMcpTool(
        server,
        entry.toolName,
        args,
        abortSignal,
        live?.runtime,
        connected,
        failed,
        operationContext
          ? {
            context: operationContext,
            toolCallId,
            name: entry.name,
            dispatchArgs: prepared.args,
          }
          : undefined,
      )
    },
  })
}
