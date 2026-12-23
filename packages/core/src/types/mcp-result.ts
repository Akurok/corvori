import { z } from 'zod'

import { utf8ByteLength } from '../utils/size'

export const MAX_MCP_RESULT_BYTES = 32 * 1024 * 1024

export const mcpResultDisplaySchema = z.object({
  server: z.string(),
  name: z.string(),
  output: z.string(),
})

/** Retains protocol extension fields without interpreting server supplied data. */
export const mcpContentSchema = z.looseObject({ type: z.string() })

export const mcpResultSchema = z.object({
  kind: z.literal('mcp-result'),
  version: z.literal(1),
  result: z.looseObject({
    content: z.array(mcpContentSchema),
    structuredContent: z.record(z.string(), z.unknown()).optional(),
    isError: z.boolean().optional(),
    _meta: z.record(z.string(), z.unknown()).optional(),
  }),
  origin: z.object({
    serverId: z.string(),
    name: z.string(),
    generation: z.string().optional(),
    operationId: z.string().optional(),
    display: mcpResultDisplaySchema.optional(),
    untrusted: z.literal(true),
  }),
})

export type McpResult = z.infer<typeof mcpResultSchema>

export type McpContent = z.infer<typeof mcpContentSchema>

/** Projects host provenance without exposing database or runtime identities. */
export function publicMcpOutput(
  output: McpResult | ReturnType<typeof mcpResultPreview>,
) {
  return {
    ...output,
    origin: {
      ...(output.origin.display ?? { name: output.origin.name }),
      untrusted: true,
    },
  }
}

/** Wraps full SDK output, including tool errors and future content blocks. */
export function mcpResult(
  result: unknown,
  origin: Omit<McpResult['origin'], 'untrusted'>,
): McpResult {
  const envelope = mcpResultSchema.parse({
    kind: 'mcp-result',
    version: 1,
    result,
    origin: { ...origin, untrusted: true },
  })
  const bytes = utf8ByteLength(JSON.stringify(envelope))
  if (bytes > MAX_MCP_RESULT_BYTES) {
    throw new Error(
      'Full MCP result exceeds the 32 MiB capacity; output was not truncated',
    )
  }
  return envelope
}

export {
  decodeMcpOutput,
  isMcpContent,
  isMcpResult,
  isMcpResultPreview,
  mcpResultBlocks,
} from './mcp-result-decode'

export type McpResultPreview = ReturnType<typeof mcpResultPreview>

/** Replaces large results with an explicitly incomplete preview. */
export function mcpResultPreview(output: McpResult) {
  return {
    kind: 'mcp-result-preview',
    version: 1,
    origin: output.origin,
    isError: output.result.isError,
    contentTypes: [
      ...new Set(output.result.content.map((part) => part.type)),
    ].slice(0, 16),
    contentBlocks: output.result.content.length,
    text: 'Full MCP output is stored separately. Load the full output to inspect it.',
  }
}
