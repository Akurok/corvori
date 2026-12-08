import { z } from 'zod'

import { APP_ID } from '../const'
import * as ToolNames from '../tool-names'

export const MCP_BROKER_TOOLS = [
  ToolNames.SEARCH_MCP_TOOLS_NAME,
  ToolNames.CALL_MCP_TOOL_NAME,
  ToolNames.MCP_PROTOCOL_TOOL_NAME,
  ToolNames.READ_MCP_OUTPUT_TOOL_NAME,
] as const

export const SKILL_BROKER_TOOLS = [
  ToolNames.LIST_SKILLS_TOOL_NAME,
  ToolNames.READ_SKILL_TOOL_NAME,
] as const
export const MCP_MANIFEST_VERSION = 7
export const MAX_MCP_CATALOG_TOOLS = 5_000
export const MAX_MCP_CATALOG_BYTES = 64 * 1024 * 1024
export const MAX_MCP_DEFINITION_BYTES = 8 * 1024 * 1024
export const DEFAULT_MCP_DEFINITION_LENGTH = 16_384
export const MCP_DEFINITION_CONTENT_TYPE = `application/vnd.${APP_ID}.mcp-definition+json` // prettier-ignore

const mcpBrokerCallFields = {
  tool: z
    .string()
    .min(1)
    .max(1024)
    .describe(
      'Use server.tool for a known native tool, or copy a callable name from search_mcp_tools including any suffix.',
    ),
  arguments: z.object({}).catchall(z.unknown()),
} as const

export const mcpBrokerCallSchema = z.object(mcpBrokerCallFields)

export const mcpDefinitionViewSchema = z.enum([
  'input',
  'output',
  'metadata',
  'full',
])
export type McpDefinitionView = z.infer<typeof mcpDefinitionViewSchema>

const mcpBrokerSearchFields = {
  query: z
    .string()
    .max(200)
    .default('')
    .describe('Search text for server labels or tool names and descriptions.'),
  server: z
    .string()
    .min(1)
    .max(1024)
    .optional()
    .describe(
      'Server name from the MCP catalog or a unique toolkit MCP key. Omit to list servers.',
    ),
  tool: z
    .string()
    .min(1)
    .max(1024)
    .optional()
    .describe(
      'Callable tool name returned by this tool. Provide to read its definition instead of searching; copy any numeric suffix exactly.',
    ),
  view: mcpDefinitionViewSchema
    .default('input')
    .describe(
      'Definition view when tool is provided. Defaults to the complete input contract; output schemas and extra metadata are opt-in.',
    ),
  cursor: z
    .string()
    .max(4096)
    .optional()
    .describe(
      'nextCursor from a search result; keep server and query unchanged.',
    ),
  limit: z
    .number()
    .int()
    .min(1)
    .max(25)
    .default(10)
    .describe('Maximum servers or tools returned per search page.'),
  offset: z
    .number()
    .int()
    .nonnegative()
    .default(0)
    .describe(
      'Character offset in the selected definition; use nextOffset to continue.',
    ),
  length: z
    .number()
    .int()
    .min(1)
    .max(32_768)
    .default(DEFAULT_MCP_DEFINITION_LENGTH)
    .describe('Maximum characters returned per definition read.'),
} as const

export const mcpBrokerSearchSchema = z.object(mcpBrokerSearchFields)

export type McpBrokerCall = z.infer<typeof mcpBrokerCallSchema>

export type McpBrokerSearch = z.infer<typeof mcpBrokerSearchSchema>

/** Keeps complete protocol definitions separate from bounded catalog summaries. */
export const mcpDefinitionSchema = z.object({
  name: z.string().min(1).max(512),
  description: z.string().optional(),
  inputSchema: z.string(),
  outputSchema: z.string().optional(),
  annotations: z.string().optional(),
  metadata: z.string(),
  diagnostic: z.string().optional(),
})

export type McpDefinition = z.infer<typeof mcpDefinitionSchema>

export type McpCatalogSnapshot = {
  id: string
  count: number
  fingerprint: string
  transport?: string
  changeToken?: number
}

/** Server-wide broker selection is distinct from individual direct tool names. */
export function mcpServerSelection(server: { id: string }) {
  return `mcp_server:${server.id}`
}

/** Scopes remembered broker approvals to one immutable catalog target. */
export function mcpApprovalKey(input: unknown): string | undefined {
  if (!input || typeof input !== 'object') return undefined
  const { serverId, toolId } = input as Record<string, unknown>
  if (typeof serverId !== 'string' || typeof toolId !== 'string')
    return undefined
  return `mcp_target:${JSON.stringify([serverId, toolId])}`
}

/** Rejects missing or malformed schemas instead of inventing an empty schema. */
export function parseMcpInputSchema(raw: string | undefined) {
  if (!raw) throw new Error('MCP input schema is missing; refresh this catalog')
  const schema: unknown = JSON.parse(raw)
  const objectSchema =
    schema && typeof schema === 'object' && !Array.isArray(schema)
  if (!objectSchema || (schema as Record<string, unknown>).type !== 'object') {
    throw new Error('MCP input schema must describe an object')
  }
  return schema as Record<string, unknown>
}
