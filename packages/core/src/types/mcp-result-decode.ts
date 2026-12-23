import type { McpContent, McpResult, McpResultPreview } from './mcp-result'

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isOptionalString(value: unknown): boolean {
  return value === undefined || typeof value === 'string'
}

/** Checks whether a value is an MCP content block without loading Zod. */
export function isMcpContent(value: unknown): value is McpContent {
  return isRecord(value) && typeof value.type === 'string'
}

function isMcpDisplay(value: unknown): boolean {
  return (
    isRecord(value)
    && typeof value.server === 'string'
    && typeof value.name === 'string'
    && typeof value.output === 'string'
  )
}

function isMcpOrigin(value: unknown): boolean {
  return (
    isRecord(value)
    && typeof value.serverId === 'string'
    && typeof value.name === 'string'
    && isOptionalString(value.generation)
    && isOptionalString(value.operationId)
    && (value.display === undefined || isMcpDisplay(value.display))
    && value.untrusted === true
  )
}

function isMcpResultPayload(value: unknown): boolean {
  return (
    isRecord(value)
    && Array.isArray(value.content)
    && value.content.every(isMcpContent)
    && (value.structuredContent === undefined || isRecord(value.structuredContent))
    && (value.isError === undefined || typeof value.isError === 'boolean')
    && (value._meta === undefined || isRecord(value._meta))
  )
}

/** Checks whether a value matches the stored MCP result envelope without loading Zod. */
export function isMcpResult(value: unknown): value is McpResult {
  return (
    isRecord(value)
    && value.kind === 'mcp-result'
    && value.version === 1
    && isMcpResultPayload(value.result)
    && isMcpOrigin(value.origin)
  )
}

/** Checks whether a value is a truncated MCP result preview envelope. */
export function isMcpResultPreview(value: unknown): value is McpResultPreview {
  return (
    !!value
    && typeof value === 'object'
    && 'kind' in value
    && value.kind === 'mcp-result-preview'
  )
}

/** Decodes stored envelopes while retaining existing text-only transcript output. */
export function decodeMcpOutput(value: string): unknown {
  try {
    const parsed: unknown = JSON.parse(value)
    return isMcpResult(parsed) || isMcpResultPreview(parsed) ? parsed : value
  } catch {
    return value
  }
}

/** Projects protocol resources/messages into blocks without changing stored output. */
export function mcpResultBlocks(result: McpResult['result']): McpContent[] {
  const blocks = [...result.content]
  if (Array.isArray(result.contents)) {
    for (const resource of result.contents) {
      blocks.push({ type: 'resource', resource })
    }
  }
  if (Array.isArray(result.messages)) {
    for (const message of result.messages) {
      if (!message || typeof message !== 'object') continue
      blocks.push({
        type: 'text',
        text: `Prompt message role (literal server data): ${String(message.role)}`,
      })
      if (isMcpContent(message.content)) blocks.push(message.content)
    }
  }
  return blocks
}
