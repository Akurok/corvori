import { formatAlwaysAllowLabel } from '@cv/core/approval-label'
import { type ApprovalHold, getCommand } from '@cv/core/approval-presentation'
import * as ToolNames from '@cv/core/tool-names'
import { shellRetry } from '@cv/core/shell/retry'
import type { ToolApprovals } from '@cv/core/types/tools'
import type { PathApprovalStatus } from '@cv/core/workspace/path-policy'

import { analyzeShellCommand, isFileTool, isPathForbidden, isReadOnlyShellCommand, toolNamesForApproval } from './approval'

export function alwaysLabel(
  toolName: string,
  input: unknown,
  approvals: ToolApprovals | undefined,
): string | null {
  if (toolName === ToolNames.CALL_MCP_TOOL_NAME) {
    return 'Always allow this MCP target for this session'
  }
  if (toolName !== ToolNames.SHELL_TOOL_NAME) {
    return toolNamesForApproval(toolName).length > 1
      ? 'Allow edits for this session'
      : 'Always allow for this session'
  }

  if (shellRetry(input)) return null
  const command = getCommand(input)
  if (command === null) return null

  const { unapproved } = analyzeShellCommand(command, approvals?.shell ?? [])
  if (unapproved.length === 0) return null

  return formatAlwaysAllowLabel(unapproved)
}

export function approvalHold(
  toolName: string,
  input: unknown,
  mode: string | undefined,
  pathStatus?: PathApprovalStatus,
): ApprovalHold {
  if (toolName !== ToolNames.SHELL_TOOL_NAME) {
    if (isFileTool(toolName) && pathStatus) return pathStatus
    const path = (input as { path?: string } | undefined)?.path
    return typeof path === 'string' && isPathForbidden(path)
      ? 'forbidden'
      : null
  }

  const command = getCommand(input)
  if (command === null) return null
  if (shellRetry(input)) return 'retry'
  if (pathStatus === 'forbidden') return 'forbidden'
  if (mode === 'plan' && !isReadOnlyShellCommand(command)) return 'plan'
  return pathStatus ?? null
}
