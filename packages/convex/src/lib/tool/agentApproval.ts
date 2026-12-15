import { type ApprovalHold, getCommand } from '@cv/core/approval-presentation'
import { MAX_APPROVAL_PATTERNS } from '@cv/core/limits'
import { SHELL_TOOL_NAME } from '@cv/core/tool-names'
import type { AgentAutoApprove } from '@cv/core/types/agents'
import { approvalPathsError, isPathForbidden } from '@cv/core/workspace/path-policy'
import { aliasSessionPath } from '@cv/core/workspace/scoped-path'

import { analyzeShellCommand, isFileTool } from './approval'
import { retrySessionGrant, type ShellRetryReview } from './shellRetryApproval'

type AgentApprovalInput = {
  toolName: string
  input: unknown
  hold: ApprovalHold
  mode?: string
  paths?: string[]
  sessionRoot?: string
  retryReview?: ShellRetryReview
}

/** Reuse the agent allowlist only for grants it can represent in full. */
export function agentApprovalGrant(
  request: AgentApprovalInput,
  approvals: AgentAutoApprove = {},
) {
  const { toolName, input, hold, mode, retryReview, paths, sessionRoot } = request
  if (mode === 'plan') return
  if (hold === 'paths' && (toolName === SHELL_TOOL_NAME || isFileTool(toolName))) {
    return agentPathGrant(paths, sessionRoot, approvals.paths)
  }
  if (toolName !== SHELL_TOOL_NAME) return

  if (hold === 'retry') {
    const grant = retrySessionGrant(input, retryReview, approvals, mode)
    if (grant?.list !== 'shell' || !grant.additions.length) return
    return {
      list: 'shell' as const,
      values: grant.patterns,
      allowlist: [...(approvals.shell ?? []), ...grant.additions],
    }
  }
  if (hold !== null) return

  const command = getCommand(input)
  if (!command) return
  const { unsafe, unapproved } = analyzeShellCommand(command, approvals.shell ?? [])
  if (unsafe || !unapproved.length) return
  const allowlist = [...(approvals.shell ?? []), ...unapproved]
  if (allowlist.length > MAX_APPROVAL_PATTERNS) return
  return { list: 'shell' as const, values: unapproved, allowlist }
}

function agentPathGrant(
  paths: string[] | undefined,
  sessionRoot: string | undefined,
  existing: string[] = [],
) {
  if (!paths?.length || paths.some(path => !isPermanentPath(path, sessionRoot))) return
  const saved = new Set(existing)
  const values = paths.filter(path => !saved.has(path))
  if (!values.length) return
  const allowlist = [...existing, ...values]
  if (approvalPathsError(allowlist)) return
  return { list: 'paths' as const, values, allowlist }
}

function isPermanentPath(path: string, sessionRoot?: string) {
  return /^(?:\/|[a-z]:[\\/]|\\\\)/i.test(path)
    && path === path.trim()
    && !isPathForbidden(path)
    && aliasSessionPath(path, sessionRoot) === path
}
