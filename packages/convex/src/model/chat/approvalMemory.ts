import { mcpExecutionSelectionKey } from '@cv/core/mcp-tool-selection'
import { getCommand } from '@cv/core/approval-presentation'
import * as ToolNames from '@cv/core/tool-names'
import { mcpApprovalKey } from '@cv/core/types/mcp-catalog'
import { mcpProtocolApprovalKey } from '@cv/core/types/mcp-protocol'
import type { RememberScope } from '@cv/core/types/tools'

import type { AuthMutationCtx } from '../../functions'
import { analyzeShellCommand, isFileMutationTool, isFileTool } from '../../lib/tool/approval'
import { approvalTarget, findName } from '../mcp/brokerNames'
import { allowToolPaths } from '../session/sessionWorkspace'
import { appendApprovals, getApprovals } from '../session/state'
import type { Session } from '../session/types'

/** The tool call an approval answered. */
export type ApprovedTool = {
  toolName: string
  input: unknown
  /** Sensitive paths resolved when the approval was requested. */
  paths?: string[]
}

export async function rememberApproval(
  ctx: AuthMutationCtx,
  session: Session,
  matched: ApprovedTool,
  scope: RememberScope,
) {
  if (matched.toolName === ToolNames.SHELL_TOOL_NAME) {
    const input = matched.input as { retry?: unknown } | null
    if (input?.retry !== undefined) return
  }
  if (scope === 'paths') {
    return rememberPaths(ctx, session, matched)
  }
  if (isFileMutationTool(matched.toolName)) return

  const approvals = await getApprovals(ctx, session._id)

  if (matched.toolName === ToolNames.SHELL_TOOL_NAME) {
    const command = getCommand(matched.input)
    const additions = command
      ? analyzeShellCommand(command, approvals.shell ?? []).unapproved
      : []
    if (additions.length === 0) return

    await appendApprovals(ctx, session._id, 'shell', additions)
    return
  }

  const tools = approvals.tools ?? []
  const targetKey = matched.toolName === ToolNames.CALL_MCP_TOOL_NAME
    ? mcpApprovalKey(await approvalTarget(ctx, session._id, matched.input))
    : matched.toolName === ToolNames.MCP_PROTOCOL_TOOL_NAME
    ? await protocolApproval(ctx, session, matched.input)
    : mcpExecutionSelectionKey(matched.toolName)
  if (matched.toolName === ToolNames.CALL_MCP_TOOL_NAME && !targetKey) return

  if (matched.toolName === ToolNames.MCP_PROTOCOL_TOOL_NAME && !targetKey) return

  const name = targetKey ?? matched.toolName
  if (tools.includes(name)) return

  await appendApprovals(ctx, session._id, 'tools', [name])
}

async function protocolApproval(
  ctx: AuthMutationCtx,
  session: Session,
  input: unknown,
) {
  const server = (input as { server?: string } | null)?.server
  if (typeof server !== 'string') return
  const binding = await findName(ctx, session._id, 'server', server)
  return binding ? mcpProtocolApprovalKey(input, binding.target) : undefined
}

/** Saves the verified paths attached to the approval request. */
async function rememberPaths(
  ctx: AuthMutationCtx,
  session: Session,
  matched: ApprovedTool,
) {
  const supportsPathGrants = matched.toolName === ToolNames.SHELL_TOOL_NAME
    || isFileTool(matched.toolName)
  if (!supportsPathGrants || !matched.paths?.length) return

  return allowToolPaths(ctx, {
    sessionId: session._id,
    paths: matched.paths,
  })
}
