import {
  type McpDefinitionPage,
  presentMcpDefinition,
} from '@cv/core/mcp-definition-presentation'
import {
  DEFAULT_MCP_DEFINITION_LENGTH,
  type McpBrokerSearch,
} from '@cv/core/types/mcp-catalog'

import { internal } from '../../_generated/api'
import { ToolError } from '../../errors'
import type { search as searchBroker } from '../mcp/brokerAccess'
import type { createMcpDefinitionReader } from './mcpDefinition'
import type { McpOperationContext } from './mcpOperation'

type DefinitionReader = ReturnType<typeof createMcpDefinitionReader>
type SearchPage = Awaited<ReturnType<typeof searchBroker>>

/** Includes just one complete input schema without expanding general search pages. */
export async function includeExactInputSchema(
  operation: McpOperationContext,
  input: McpBrokerSearch,
  page: SearchPage,
  read: DefinitionReader,
) {
  if (input.cursor || !('tools' in page)) return page
  const [match, ...others] = page.tools
  if (!match || match.originalName !== input.query || match.diagnostic) {
    return page
  }

  const target = await definitionTarget(operation, match.name)
  const definition = await read(target.tool)
  if (definition.diagnostic) return page
  if (definition.inputSchema.length > DEFAULT_MCP_DEFINITION_LENGTH) {
    const definitionLookup = { tool: match.name }
    return { ...page, tools: [{ ...match, definitionLookup }, ...others] }
  }

  const inputSchema: unknown = JSON.parse(definition.inputSchema)
  // Convex reserves $-prefixed keys in objects, including JSON Schema's $ref.
  return JSON.stringify({
    ...page,
    tools: [{ ...match, inputSchema }, ...others],
  })
}

/** Returns a call-ready object, or explicit ranges of the selected view when large. */
export async function readMcpBrokerDefinition(
  operation: McpOperationContext,
  input: McpBrokerSearch,
  read: DefinitionReader,
) {
  const target = await definitionTarget(operation, input.tool!)
  const definition = await read(target.tool)
  const presented = presentMcpDefinition(definition, input.tool!, input.view)
  const text = JSON.stringify(presented)
  const range = definitionRange(text, input)
  const includesInput = input.view === 'input' || input.view === 'full'

  const page: McpDefinitionPage = {
    name: input.tool!,
    originalName: definition.name,
    catalogRevision: target.catalogRevision,
    view: input.view,
    diagnostic: definition.diagnostic,
    inputSchemaComplete: includesInput && range.wholeDefinition,
    hasMore: range.end < text.length,
    offset: input.offset,
    nextOffset: range.end < text.length ? range.end : null,
    totalCharacters: text.length,
    ...(range.wholeDefinition
      ? { definition: presented }
      : { text: text.slice(input.offset, range.end) }),
  }

  // Convex reserves $-prefixed keys; the model converter sends this JSON verbatim
  return JSON.stringify(page)
}

async function definitionTarget(operation: McpOperationContext, tool: string) {
  const target = await operation.ctx.runQuery(internal.mcpBroker._target, {
    ...operation.execution,
    tool,
    forDefinition: true,
  })
  if (!target) {
    const name = JSON.stringify(tool)
    throw new ToolError(
      `Unknown MCP tool name ${name}. Search by server and query first.`,
    )
  }
  return target
}

function definitionRange(text: string, input: McpBrokerSearch) {
  if (input.offset > text.length)
    throw new ToolError('MCP definition offset is out of range')
  const end = Math.min(text.length, input.offset + input.length)
  return { end, wholeDefinition: input.offset === 0 && end === text.length }
}
