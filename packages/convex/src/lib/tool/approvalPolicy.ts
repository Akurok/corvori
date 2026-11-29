import { formatAlwaysAllowLabel } from '@cv/core/approval-label'
import { type ApprovalHold, getCommand } from '@cv/core/approval-presentation'
import { CALL_MCP_TOOL_NAME, SHELL_TOOL_NAME } from '@cv/core/const'
import { shellRetry } from '@cv/core/shell/retry'
import type { ToolApprovals } from '@cv/core/types/tools'
import type { PathApprovalStatus } from '@cv/core/workspace/path-policy'

import {
  analyzeShellCommand,
  isFileTool,
  isPathForbidden,
  isReadOnlyShellCommand,
  toolNamesForApproval,
} from './approval'

export function alwaysLabel(
  toolName: string,
  input: unknown,
  approvals: ToolApprovals | undefined,
): string | null {
  if (toolName === CALL_MCP_TOOL_NAME)
    return 'Always allow this MCP target for this session'
  if (toolName !== SHELL_TOOL_NAME) {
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

// prettier-ignore
export const HOLD_HINTS: Record<NonNullable<ApprovalHold>, string> = {
  retry: 'If approved, this command will re-run outside the sandbox.',
  forbidden: 'This command is trying to access a forbidden path.',
  plan: 'Plan mode is enabled and this command is not recognized as read-only.',
  paths: 'This accesses git-ignored files or paths outside the workspace.',
  analysis: 'This command\'s file paths cannot be automatically verified.',
}

export function approvalHold(
  toolName: string,
  input: unknown,
  mode: string | undefined,
  pathStatus?: PathApprovalStatus,
): ApprovalHold {
  if (toolName !== SHELL_TOOL_NAME) {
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
