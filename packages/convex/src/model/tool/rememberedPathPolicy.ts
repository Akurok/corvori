import * as ToolNames from '@cv/core/tool-names'
import { canonicalApprovalPaths, isCanonicalPathAllowed, pathApprovalStatus, type PathCheckResult } from '@cv/core/workspace/path-policy'

import { fileToolPath, isFileTool } from '../../lib/tool/approval'
import type { PathDecision } from '../../validators/approvals'
import type { WorkspaceToolContext } from './context'
import type { FilesystemCall } from './executionApprovals'
import { checkToolPaths } from './paths'

type Decision = Omit<PathDecision, 'id' | 'approvalId' | 'inputKey'>

function pathDecision(
  result: PathCheckResult | null,
  paths: string[],
): Decision {
  const agentPaths = canonicalApprovalPaths(result)
  return {
    approved: !!result?.complete && !result.uncovered.length
      && result.resolved.some((item) =>
        item.allowed && isCanonicalPathAllowed(item.absolutePath, paths)
      ),
    status: pathApprovalStatus(result),
    paths: result?.complete ? result.uncovered : [],
    ...(agentPaths && { agentPaths }),
  }
}

export const unverifiable = pathDecision(null, [])

/** Applies the file approval gate and verifies that a saved path covers the call. */
export async function rememberedPathDecision(
  context: WorkspaceToolContext,
  call: FilesystemCall,
  paths: string[],
): Promise<Decision> {
  if (!isFileTool(call.name)) return unverifiable
  const approvals = await context.approvals?.()
  const path = fileToolPath(call.name, call.input)
  if (typeof path !== 'string') return unverifiable
  const result = await checkToolPaths([path], context, approvals?.paths)
  if (result?.resolved.some(({ sensitive }) => sensitive)) return unverifiable
  const decision = pathDecision(result, paths)
  if (call.name !== ToolNames.READ_FILE_TOOL_NAME && await context.isPlanMode?.()) {
    return { ...decision, approved: false, hold: 'plan' }
  }
  return decision
}
