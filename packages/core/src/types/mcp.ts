import { z } from 'zod'

import { utf8ByteLength } from '../utils/size'
import { MAX_MCP_CATALOG_TOOLS } from './mcp-catalog'

export const MCP_TRANSPORTS = ['auto', 'http', 'sse', 'ws', 'stdio'] as const

export type McpTransport = (typeof MCP_TRANSPORTS)[number]

/** A transport that can be dialed when using `auto`. */
export type McpDialedTransport = Exclude<McpTransport, 'auto'>

export const mcpTransportSchema = z.enum(MCP_TRANSPORTS)

export const SUPPORTED_MCP_TRANSPORTS = [
  { id: 'stdio', label: 'Local process' },
  { id: 'auto', label: 'Auto' },
  { id: 'http', label: 'HTTP' },
  { id: 'sse', label: 'SSE' },
  { id: 'ws', label: 'WebSocket' },
] as const satisfies readonly { id: McpTransport; label: string }[]

/**
 * Streamable HTTP first since SSE is getting deprecated. WebSocket stays a
 * deliberate user choice.
 */
const AUTO_TRANSPORTS = [
  'http',
  'sse',
] as const satisfies readonly McpDialedTransport[]

/** Transports to try in order for a configured transport preference. */
export function mcpTransportCandidates(
  transport: McpTransport,
): readonly McpDialedTransport[] {
  return transport === 'auto' ? AUTO_TRANSPORTS : [transport]
}

/** A tool discovered from an external MCP server. */
export const mcpToolMetaSchema = z.object({
  nameClash: z.boolean().optional(),
  name: z.string(),
  allowInReadOnly: z.boolean().optional(),
  nameOverride: z.string().optional(), // user's custom alias
  description: z.string().optional(),
  descriptionOverride: z.string().optional(), // user's custom description
  inputSchema: z.string().optional(), // kept raw to avoid Convex rejections
  definitionRef: z.string().optional(),
  diagnostic: z.string().optional(),
  enabled: z.boolean().optional(),
})

/** Optional local launch settings; credentials are resolved only on the server. */
export const mcpLaunchSchema = z.object({
  toolkitBinding: z
    .object({ root: z.string(), revision: z.string() })
    .optional(),
  command: z.string().optional(),
  args: z.array(z.string()).optional(),
  cwd: z.string().optional(),
  env: z
    .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(4096))
    .optional(),
  secretEnv: z
    .record(z.string().regex(/^[A-Za-z_][A-Za-z0-9_]*$/), z.string().max(4096))
    .optional(),
  startupTimeoutMs: z.number().int().min(100).max(300_000).optional(),
  requestTimeoutMs: z.number().int().min(100).max(86_400_000).optional(),
  maxTotalTimeoutMs: z.number().int().min(100).max(86_400_000).optional(),
})

const connectionFields = mcpLaunchSchema.extend({
  url: z.string().default(''),
  apiKey: z.string().optional(),
})

export const mcpConnectionSchema = z.union([
  connectionFields.extend({
    transport: z.literal('stdio'),
    command: z.string().trim().min(1),
  }),
  connectionFields
    .extend({
      transport: z.enum(['auto', 'http', 'sse', 'ws']),
      url: z.string().url(),
    })
    .refine((connection) => isMcpUrl(connection.url, connection.transport), {
      message: 'URL scheme does not match the MCP transport',
      path: ['url'],
    }),
])

export const mcpServerSchema = connectionFields.extend({
  toolkitId: z.string().optional(),
  componentName: z.string().optional(),
  recordId: z.string().optional(),
  id: z.string(),
  label: z.string().min(1),
  transport: mcpTransportSchema,
  revision: z.number().optional(),
  enabled: z.boolean(),
  tools: z.array(mcpToolMetaSchema).optional(),
  catalogId: z.string().optional(),
  catalogCount: z.number().optional(),
  catalogError: z.string().optional(),
  brokerEnabled: z.boolean().optional(),
})

export type McpToolMeta = z.infer<typeof mcpToolMetaSchema>
export type McpServer = z.infer<typeof mcpServerSchema>
export type McpConnection = z.infer<typeof mcpConnectionSchema>

export type McpRuntimeScope = {
  epoch?: number
  key: string
  ownerId: string
  sessionId: string
  agentId: string
  serverId: string
  revision: string
}

export const MAX_MCP_STDERR_CHARS = 8192

export type McpRuntimeStatus = {
  scope: McpRuntimeScope
  bootId: string
  generation: string
  state: 'connecting' | 'connected' | 'closing' | 'closed' | 'lost'
  transport?: McpDialedTransport
  reason?: string
  stderr: string
  catalogStale?: boolean
  initialization?: string
}

/** Checks network schemes without excluding deliberately selected WebSockets. */
export function isMcpUrl(url: string, transport: McpTransport): boolean {
  try {
    const protocol = new URL(url).protocol
    return transport === 'ws'
      ? protocol === 'ws:' || protocol === 'wss:'
      : protocol === 'http:' || protocol === 'https:'
  } catch {
    return false
  }
}

/** Rejects oversized legacy settings explicitly without altering their content. */
export function validateMcpTools(tools: McpToolMeta[]): McpToolMeta[] {
  if (tools.length > MAX_MCP_CATALOG_TOOLS) {
    throw new Error('MCP catalog capacity exceeded; no tools were saved')
  }
  const bytes = (value: unknown) => utf8ByteLength(JSON.stringify(value))
  if (
    bytes(tools) > 4 * 1024 * 1024
    || tools.some((tool) => bytes(tool) > 768 * 1024)
  ) {
    throw new Error(
      'MCP settings are too large; save the server and refresh its catalog',
    )
  }
  return tools
}

export function isMcpTransport(value: unknown): value is McpTransport {
  return (
    typeof value === 'string' && MCP_TRANSPORTS.includes(value as McpTransport)
  )
}

/** The user-facing alias, falling back to the name discovered from the server. */
export function mcpToolAlias(tool: {
  name: string
  nameOverride?: string
}): string {
  return tool.nameOverride?.trim() || tool.name
}

/** Sanitized user-facing name prefixed with its server label. */
export function mcpToolName(
  server: { label: string },
  tool: string | { name: string; nameOverride?: string },
): string {
  const value = typeof tool === 'string' ? tool : mcpToolAlias(tool)
  const suffix = value.replace(/[^A-Za-z0-9_-]+/g, '_')
  const prefix = slugify(server.label)
  return prefix ? `${prefix}_${suffix}` : suffix
}

export function mcpToolDescription(tool: {
  description?: string
  descriptionOverride?: string
}): string | undefined {
  const override = tool.descriptionOverride?.trim()
  return override || tool.description
}

function slugify(value: string): string {
  return value
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '_')
    .replace(/^_+|_+$/g, '')
}
