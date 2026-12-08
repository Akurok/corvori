import { scopedShellOperands } from '@cv/core/shell/scoped-operands'
import * as ToolNames from '@cv/core/tool-names'
import type { PathCheckResult } from '@cv/core/workspace/path-policy'
import { defaultShellDirectory } from '@cv/core/workspace/personal'

import { analyzeShellPathCandidates, isUnrestrictedAccess } from '../../lib/tool/approval'
import type { WorkspaceToolContext } from './context'
import { callMcpTool } from './mcp'

type PathCheckOptions = {
  literal?: boolean
  cwd?: string
  fileLoop?: true
  sessionPaths?: string[]
  shell?: string
}

/** Shared sidecar boundary for file and shell path decisions. */
export async function checkToolPaths(
  paths: string[],
  context: Pick<WorkspaceToolContext, 'sessionId' | 'workspaceId' | 'workspace'>, // prettier-ignore
  allowedPaths: string[] = [],
  options: PathCheckOptions = {},
): Promise<PathCheckResult | null> {
  try {
    const text = await callMcpTool(ToolNames.CHECK_PATHS_TOOL_NAME, {
      sessionId: context.sessionId,
      workspaceId: context.workspaceId,
      workspace: context.workspace,
      paths,
      allowedPaths,
      ...options,
    })
    const result = JSON.parse(text) as PathCheckResult
    if (
      typeof result.complete !== 'boolean' ||
      !Array.isArray(result.resolved) ||
      !Array.isArray(result.uncovered)
    )
      return null
    return result
  } catch {
    return null
  }
}

export async function checkShellToolPaths(
  command: string,
  context: Pick<WorkspaceToolContext, 'sessionId' | 'workspaceId' | 'workspace' | 'shell'>, // prettier-ignore
  allowedPaths: string[] = [],
  cwd = defaultShellDirectory(context.workspace),
): Promise<PathCheckResult | null> {
  const { candidates, complete, fileLoop, sessionPaths } =
    analyzeShellPathCandidates(command)
  if (!complete) return null
  const scoped = [
    ...new Set(
      scopedShellOperands(command, context.shell).map(({ path }) => path),
    ),
  ]
  const ordinary = await checkToolPaths(
    candidates.filter((path) => !scoped.includes(path)),
    context,
    allowedPaths,
    {
      cwd,
      fileLoop,
      ...(sessionPaths && { sessionPaths, shell: context.shell }),
    },
  )
  if (!scoped.length || !ordinary) return ordinary
  const aliases = await checkToolPaths(scoped, context, allowedPaths, {
    literal: true,
  })
  if (!aliases) return null
  return {
    ...ordinary,
    complete: ordinary.complete && aliases.complete,
    resolved: [...ordinary.resolved, ...aliases.resolved],
    uncovered: [...new Set([...ordinary.uncovered, ...aliases.uncovered])],
  }
}

export async function fileNeedsApproval(
  path: string,
  context: WorkspaceToolContext,
): Promise<boolean> {
  const approvals = await context.approvals?.()
  if (isUnrestrictedAccess(approvals)) return false
  const result = await checkToolPaths([path], context, approvals?.paths, {
    literal: true,
  })
  const target = result?.resolved[0]
  if (!result?.complete || !target) return true
  return !target.allowed && (target.forbidden || target.outside)
}
