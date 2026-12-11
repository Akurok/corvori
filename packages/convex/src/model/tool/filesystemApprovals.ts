import * as ToolNames from '@cv/core/tool-names'
import { stableStringify } from '@cv/core/stable-json'
import { ToolError } from '../../errors'
import type { WorkspaceToolContext } from './context'
import type { FilesystemCall } from './executionApprovals'
import { rememberedPathDecision } from './rememberedPathPolicy'

/** Rechecks automatic authorization immediately before contacting the sidecar. */
export async function approvalsForFilesystemCall(
  context: WorkspaceToolContext,
  call: FilesystemCall,
  needsApproval: (current: WorkspaceToolContext) => Promise<boolean>,
) {
  if (context.pathApprovedCalls?.has(call.id)) {
    return verifyRememberedPath(context, call)
  }
  if (!context.taskApprovals) return context.approvals?.()

  const before = await context.taskApprovals(call)
  if (before.manuallyApproved) return before.approvals

  const stillNeedsApproval = await needsApproval({
    ...context,
    approvals: async () => before.approvals,
  })
  const after = await context.taskApprovals()

  if (
    stillNeedsApproval
    || before.taskApprovalRevision !== after.taskApprovalRevision
  ) {
    throw new ToolError(
      'This tool still needs approval. Review the task approvals and try again.',
    )
  }

  return before.approvals
}

/** Verifies session authority on both sides of the sidecar path check. */
async function verifyRememberedPath(
  context: WorkspaceToolContext,
  call: FilesystemCall,
) {
  if (!context.pathPolicy) {
    throw new ToolError('Cannot verify the remembered path')
  }

  const before = await context.pathPolicy()
  const { approvals } = before
  const decision = await rememberedPathDecision({
    ...context,
    approvals: async () => approvals,
  }, call, before.sessionPaths ?? [])
  const current = await context.pathPolicy() // dprint-ignore
  if (!decision.approved || stableStringify(current) !== stableStringify(before)) {
    throw new ToolError(
      'This tool requires re-approval because its path access changed',
    )
  }

  return call.name === ToolNames.SHELL_TOOL_NAME
    ? current.approvals
    : { ...current.approvals, paths: current.sessionPaths }
}
