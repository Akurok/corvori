import { READ_FILE_TOOL_NAME, SHELL_TOOL_NAME } from '@cv/core/const'
import type { ToolApprovals } from '@cv/core/types/tools'
import { isCanonicalPathAllowed, pathApprovalStatus, type PathCheckResult } from '@cv/core/workspace/path-policy'

import { analyzeShellPathCandidates, isReadOnlyShellCommand } from '../../lib/tool/approval'
import type { PathDecision } from '../../validators/approvals'
import type { WorkspaceToolContext } from './context'
import type { FilesystemCall } from './executionApprovals'
import { checkShellToolPaths, checkToolPaths, fileApprovalRequired } from './paths'
import type { ShellJobInput } from './shell'
import { shellLaunchPolicy, workspaceSandbox } from './shellLaunchPolicy'

type Decision = Omit<PathDecision, 'id' | 'approvalId' | 'inputKey'>

function pathDecision(
  result: PathCheckResult | null,
  paths: string[],
): Decision {
  return {
    approved: !!result?.complete && !result.uncovered.length
      && result.resolved.some((item) =>
        item.allowed && isCanonicalPathAllowed(item.absolutePath, paths)
      ),
    status: pathApprovalStatus(result),
    paths: result?.complete ? result.uncovered : [],
  }
}

export const unverifiable = pathDecision(null, [])

/** Applies the normal file or shell gate and verifies that a saved path covers the call. */
export async function rememberedPathDecision(
  context: WorkspaceToolContext,
  call: FilesystemCall,
  paths: string[],
): Promise<Decision> {
  const approvals = await context.approvals?.()
  if (call.name === SHELL_TOOL_NAME) {
    const input = call.input as ShellJobInput | null
    if (typeof input?.command !== 'string' || input.retry) return unverifiable
    return reviewShell(context, input, paths, approvals)
  }

  const path = (call.input as { path?: string } | null)?.path
  if (typeof path !== 'string') return unverifiable
  const result = await checkToolPaths([path], context, approvals?.paths, {
    literal: true,
  })
  const decision = pathDecision(result, paths)
  if (call.name !== READ_FILE_TOOL_NAME && await context.isPlanMode?.()) {
    return { ...decision, approved: false, hold: 'plan' }
  }
  return {
    ...decision,
    approved: decision.approved
      && !fileApprovalRequired(call.name, result, approvals),
  }
}

async function reviewShell(
  context: WorkspaceToolContext,
  input: ShellJobInput,
  paths: string[],
  approvals?: ToolApprovals,
): Promise<Decision> {
  const result = await checkShellToolPaths(input.command, context,
    approvals?.paths, input.cwd)
  const decision = pathDecision(result, paths)
  const review = { ...decision, approved: false }
  if (await context.isPlanMode?.() && !isReadOnlyShellCommand(input.command)) {
    return { ...review, hold: 'plan' }
  }

  const { available } = await workspaceSandbox(context.shell)
  if (!available) return { ...review, hold: 'sandbox' }
  const gate = await shellLaunchPolicy(input, context, true, approvals)
  if (gate === 'fallback') return { ...review, hold: 'sandbox' }
  if (gate !== 'allow') return review

  // Sandboxed scripts can be gated on cwd even when their operands are opaque. dprint-ignore
  if (input.cwd && !result && !analyzeShellPathCandidates(input.command).complete) {
    const directory = await checkToolPaths([], context, approvals?.paths, {
      cwd: input.cwd,
    })
    return pathDecision(directory, paths)
  }
  return decision
}
