import { sha256 } from '@cv/core/sha256'
import { stableStringify } from '@cv/core/stable-json'
import type { McpServer } from '@cv/core/types/mcp'
import { mapMcpStrings, mcpPathAliases } from '@cv/core/types/mcp-paths'
import { unescapeScopedPath } from '@cv/core/workspace/scoped-path'

import { internal } from '../../_generated/api'
import { ToolError } from '../../errors'
import type { McpOperationContext } from './mcpOperation'
import { resolveScopedArguments } from './scopedArguments'

export const MCP_PATH_GUIDANCE =
  'Local MCP accepts session://, workspace:// and agent:// paths. '
  + 'For a literal URI, escape the prefix as session:\\//path (double the backslash in JSON).'

export async function prepareMcpArguments(
  context: McpOperationContext | undefined,
  server: Pick<McpServer, 'transport'> | undefined,
  raw: unknown,
  options: { allowedPaths?: string[]; resource?: boolean } = {},
) {
  const { paths, hasEscapes } = mcpPathAliases(raw)

  if (!paths.length && !hasEscapes) {
    return { args: raw, authority: [] }
  }
  if (paths.length && server?.transport !== 'stdio') {
    throw new ToolError(
      'This MCP server cannot resolve local aliases. Supply a server-visible path or escape the prefix for a literal URI.',
    )
  }
  if (paths.length && !context) {
    throw new ToolError('No authorized filesystem context for this MCP call')
  }

  const resolved = paths.length
    ? await resolveScopedArguments(context!.ctx, context!.execution, paths,
      options.allowedPaths)
    : []
  const replacements = new Map(
    paths.map((path, index) => [path, resolved[index]!]),
  )
  const args = mapMcpStrings(raw, (text) => {
    const resolved = replacements.get(text)
    return unescapeScopedPath(text)
      ?? (options.resource ? resolved?.uri : resolved?.path) ?? text
  })

  return { args, authority: resolved.map(({ authority }) => authority) }
}

export async function bindPathArguments(
  context: Pick<McpOperationContext, 'ctx' | 'execution' | 'messageId'>,
  input: {
    toolCallId: string
    target: unknown
    input: unknown
    args: unknown
    authority: unknown[]
  },
  create: boolean,
) {
  if (!input.authority.length) return
  const fingerprint = await sha256(stableStringify(input))
  await context.ctx.runMutation(internal.mcpOperations._bindPaths, {
    ...context.execution,
    messageId: context.messageId,
    toolCallId: input.toolCallId,
    fingerprint,
    create,
  })
}
