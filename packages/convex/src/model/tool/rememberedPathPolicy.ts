import { requestsHostShell } from '@cv/core/shell/access-request'
import * as ToolNames from '@cv/core/tool-names'
import type { ToolApprovals } from '@cv/core/types/tools'
import { canonicalApprovalPaths, isCanonicalPathAllowed, pathApprovalStatus, type PathCheckResult } from '@cv/core/workspace/path-policy'

import { analyzeShellPathCandidates, fileToolPath, isReadOnlyShellCommand } from '../../lib/tool/approval'
import type { PathDecision } from '../../validators/approvals'
import type { WorkspaceToolContext } from './context'
import type { FilesystemCall } from './executionApprovals'
import { checkShellToolPaths, checkToolPaths } from './paths'
import type { ShellJobInput } from './shell'
import { shellLaunchPolicy, workspaceSandbox } from './shellLaunchPolicy'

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

/** Applies the normal file or shell gate and verifies that a saved path covers the call. */
export async function rememberedPathDecision(
  context: WorkspaceToolContext,
  call: FilesystemCall,
  paths: string[],
): Promise<Decision> {
  const approvals = await context.approvals?.()
  if (call.name === ToolNames.SHELL_TOOL_NAME) {
    const input = call.input as ShellJobInput | null
    if (typeof input?.cmd !== 'string' || requestsHostShell(input)) return unverifiable
    return reviewShell(context, input, paths, approvals)
  }

  const path = fileToolPath(call.name, call.input)
  if (typeof path !== 'string') return unverifiable
  const result = await checkToolPaths([path], context, approvals?.paths, {
    literal: true,
  })
  const decision = pathDecision(result, paths)
  if (call.name !== ToolNames.READ_FILE_TOOL_NAME && await context.isPlanMode?.()) {
    return { ...decision, approved: false, hold: 'plan' }
  }
  return decision
}

async function reviewShell(
  context: WorkspaceToolContext,
  input: ShellJobInput,
  paths: string[],
  approvals?: ToolApprovals,
): Promise<Decision> {
  const result = await checkShellToolPaths(input.cmd, context, approvals?.paths,
    input.cwd)
  const decision = pathDecision(result, paths)
  const review = { ...decision, approved: false }
  if (await context.isPlanMode?.() && !isReadOnlyShellCommand(input.cmd)) {
    return { ...review, hold: 'plan' }
  }

  const { available } = await workspaceSandbox(context.shell)
  if (!available) return { ...review, hold: 'sandbox' }
  const gate = await shellLaunchPolicy(input, context, true, approvals)
  if (gate === 'fallback' || (typeof gate === 'object' && 'scopeError' in gate)) {
    return { ...review, hold: 'sandbox' }
  }
  if (gate !== 'allow') return review

  // Sandboxed scripts can be gated on cwd even when their operands are opaque. dprint-ignore
  if (input.cwd && !result && !analyzeShellPathCandidates(input.cmd).complete) {
    const directory = await checkToolPaths([], context, approvals?.paths, {
      cwd: input.cwd,
    })
    return pathDecision(directory, paths)
  }
  return decision
}
