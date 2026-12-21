import { directShellFileTargets } from '@cv/core/shell/direct-file-access'
import { stableStringify } from '@cv/core/stable-json'
import type { ToolApprovals } from '@cv/core/types/tools'

import { ToolError } from '../../errors'
import { projectKey, type ShellPathAccess } from '../../lib/tool/shellPathApproval'
import type { WorkspaceToolContext } from './context'
import type { ShellJobInput } from './shellContracts'
import { reviewSandboxLaunch } from './shellLaunchPolicy'

/** Sidecar resolution checks both the literal name and its actual filesystem target. */
export function hasReviewableTargets(input: ShellJobInput) {
  return directShellFileTargets(input.cmd).some(step => step.targets.length)
}

export async function shellAccessReview(
  input: ShellJobInput,
  context: WorkspaceToolContext,
  approvals: ToolApprovals | undefined,
  shell: string | undefined,
  toolCallId: string,
) {
  if (!hasReviewableTargets(input)) return false
  const review = await reviewSandboxLaunch(input, context, approvals)
  if (!review.sensitivePaths.length) return false
  if (!shell) throw new ToolError('Cannot identify the shell for approval')
  context.shellPathReviews?.set(toolCallId, {
    cwd: review.cwd,
    shell,
    workspace: projectKey(context.workspace),
    prefixes: [],
    sensitivePaths: review.sensitivePaths,
  })
  return true
}

export async function authorizeShellAccess(
  input: ShellJobInput,
  context: WorkspaceToolContext,
  approvals: ToolApprovals | undefined,
  shell: string | undefined,
  access: ShellPathAccess | undefined,
) {
  if (!hasReviewableTargets(input) && !access) return {}
  const { cwd, sensitivePaths } = await reviewSandboxLaunch(input, context, approvals)
  if (!access && !sensitivePaths.length) return {}
  const current = access?.once && access.workspace === projectKey(context.workspace)
    && access.shell === shell && access.cwd === cwd
    && stableStringify(access.sensitivePaths) === stableStringify(sensitivePaths)
  if (!current) {
    throw new ToolError('The command needs fresh approval for its sensitive files')
  }
  return { sensitivePaths }
}
