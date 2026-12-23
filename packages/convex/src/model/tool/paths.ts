import type { CheckedPath, PathCheckResult } from '@cv/core/workspace/path-policy'

import { isUnrestrictedAccess } from '../../lib/tool/approval'
import { postSidecar } from '../sidecar'
import type { WorkspaceToolContext } from './context'

function isCheckedPath(item: CheckedPath) {
  return typeof item?.absolutePath === 'string'
    && typeof item.path === 'string'
    && typeof item.allowed === 'boolean'
    && typeof item.outside === 'boolean'
    && typeof item.forbidden === 'boolean'
    && typeof item.sensitive === 'boolean'
}

/** Check literal file targets. An unavailable or malformed response grants no access. */
export async function checkToolPaths(
  paths: string[],
  context: Pick<WorkspaceToolContext, 'sessionId' | 'workspaceId' | 'workspace'>,
  allowedPaths: string[] = [],
): Promise<PathCheckResult | null> {
  try {
    const result = await postSidecar<PathCheckResult>('/workspace/check-paths', {
      sessionId: context.sessionId,
      workspaceId: context.workspaceId,
      workspace: context.workspace,
      paths,
      allowedPaths,
    })
    if (
      typeof result.complete !== 'boolean'
      || !Array.isArray(result.resolved)
      || !Array.isArray(result.uncovered)
      || !result.resolved.every(isCheckedPath)
      || (result.complete && result.resolved.length !== paths.length)
    ) return null
    return result
  } catch {
    return null
  }
}

export async function fileNeedsApproval(
  path: string,
  context: WorkspaceToolContext,
  operation: 'read' | 'write',
): Promise<boolean> {
  const approvals = await context.approvals?.()
  if (isUnrestrictedAccess(approvals)) return false
  const result = await checkToolPaths([path], context, approvals?.paths)
  const target = result?.resolved[0]
  if (!result?.complete || !target) return true
  return !!target.sensitive
    || (operation === 'write' && !target.allowed && (target.forbidden || target.outside))
}
