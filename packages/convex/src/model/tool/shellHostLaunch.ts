import { getDescription } from '@cv/core/approval-presentation'
import * as ToolNames from '@cv/core/tool-names'
import { parseScopedPath } from '@cv/core/workspace/scoped-path'

import { ToolError } from '../../errors'
import { exactShellKey } from '../../lib/tool/shellHostApproval'
import { projectKey } from '../../lib/tool/shellPathApproval'
import { postSidecar } from '../sidecar'
import { workspaceArgs, type WorkspaceToolContext } from './context'
import type { ExecutionApprovals } from './executionApprovals'
import { shellLaunchRequest } from './shell'
import type { ShellJobInput, ShellJobOptions } from './shellContracts'
import { ShellSandboxScopeError } from './shellLaunchPolicy'
import { shouldBindSessionDir } from './shellSessionDir'

type HostShellContext = {
  context: WorkspaceToolContext
  shell?: string
  qualified: boolean
}

export type ScopedShellTarget = { alias: string; target: string }

export function createHostShellLaunch({ context, shell, qualified }: HostShellContext) {
  async function assertAvailable(input: ShellJobInput) {
    if (!shell || await context.isPlanMode?.()) {
      throw new ShellSandboxScopeError(
        'Requests to run outside the sandbox are unavailable in this mode',
      )
    }
    if (!getDescription(input)) {
      throw new ShellSandboxScopeError(
        'Use desc to explain why this command needs to run outside the sandbox',
      )
    }
  }

  function hostJob(input: ShellJobInput, approvals?: ExecutionApprovals['approvals']) {
    const cwdGrant = input.cwd && !parseScopedPath(input.cwd).explicit ? [input.cwd] : []
    return {
      ...workspaceArgs(context),
      shell,
      allowedPaths: [...(approvals?.paths ?? []), ...cwdGrant],
    }
  }

  async function review(
    input: ShellJobInput,
    toolCallId: string,
    scopedPaths?: ScopedShellTarget[],
  ) {
    await assertAvailable(input)
    const request = shellLaunchRequest(hostJob(input, await context.approvals?.()), input,
      {
        scopedPaths,
        bindSessionDir: shouldBindSessionDir(input.cmd, context),
      })
    const reviewed = await postSidecar<{ cwd: string; shell: string; key: string }>(
      '/shell/host/review',
      request,
    )
    if (reviewed.shell !== shell) {
      throw new ShellSandboxScopeError('The shell changed before approval')
    }
    const grantQualified = qualified && !context.allowInteractiveShells
    context.shellHostReviews?.set(toolCallId, {
      ...reviewed,
      ...(grantQualified && { qualified: true }),
      workspace: projectKey(context.workspace),
      exactKey: await exactShellKey(input.cmd, reviewed.shell),
    })
  }

  async function approved(
    input: ShellJobInput,
    toolCallId: string,
    policy?: ExecutionApprovals,
  ) {
    await assertAvailable(input)
    const review = policy?.shellHostReview
    const matching = review?.key && review.shell === shell
      && review.workspace === projectKey(context.workspace)
    if (
      !policy?.manuallyApproved || !matching || policy.shellAccess
      || context.pathApprovedCalls?.has(toolCallId)
    ) {
      throw new ToolError(
        'Running outside the sandbox requires approval for this command and working directory',
      )
    }
    const claimed = await context.claimHostShell?.({
      id: toolCallId,
      name: ToolNames.SHELL_TOOL_NAME,
      input,
    }, review.key)
    if (!claimed) {
      throw new ToolError(
        'This shell access request has expired. Request approval again.',
      )
    }
    const options: ShellJobOptions = {
      hostReview: review.key,
      bindSessionDir: shouldBindSessionDir(input.cmd, context),
    }
    return { job: hostJob(input, policy.approvals), options }
  }

  return { supported: !!shell, review, approved }
}
