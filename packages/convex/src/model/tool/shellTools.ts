import {
  KILL_SHELL_TOOL_NAME,
  SHELL_OUTPUT_TOOL_NAME,
  SHELL_TOOL_NAME,
} from '@cv/core/const'
import { hasGitHubQueryGrant } from '@cv/core/shell/direct-command'
import { stableStringify } from '@cv/core/stable-json'
import { TOOL_DESCRIPTIONS, shellToolDescription } from '@cv/core/types'
import type { ShellToolOutput, ToolApprovals } from '@cv/core/types/tools'
import { parseScopedPath } from '@cv/core/workspace/scoped-path'

import { ToolError } from '../../errors'
import {
  analyzeShellPathCandidates,
  isReadOnlyShellCommand,
  isToolAutoApproved,
  isUnrestrictedAccess,
} from '../../lib/tool/approval'
import { getSidecar, postSidecar } from '../sidecar'
import {
  type WatchedJobRef,
  type WorkspaceToolContext,
  workspaceArgs,
} from './context'
import { approvalsForFilesystemCall } from './filesystemApprovals'
import { checkShellToolPaths, checkToolPaths } from './paths'
import {
  type ShellJobInput,
  type ShellOutputInput,
  executeShellJob,
  executeShellOutput,
  killShell,
  shellLaunchRequest,
  shellToModelOutput,
} from './shell'
import {
  killShellFields,
  shellFields,
  shellOutputFields,
  shellRetryField,
} from './shellFields'
import { shellWaitSeconds, waitForShell } from './shellTimedWait'

export async function createShellTool(context: WorkspaceToolContext) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  const workspaceShell = !!(context.workspace && context.findShell)
  const capability = workspaceShell ? await shellCapability() : undefined
  const docker = capability?.backend === 'docker'
  const sandboxAvailable =
    capability?.automaticShellExecution === true &&
    (docker || supportsSandboxShell(context.shell, capability.platform))
  const fallbackRequests = new Map<string, string>()

  async function needsLaunchApproval(
    input: ShellJobInput,
    current: WorkspaceToolContext,
    toolCallId: string,
  ) {
    fallbackRequests.delete(toolCallId)
    if (input.retry) return true
    const approvals = await current.approvals?.()
    if (isUnrestrictedAccess(approvals)) return false
    if (!sandboxAvailable || (await current.isPlanMode?.())) {
      return shellNeedsApproval(input.command, current, input.cwd)
    }

    const probe = await postSidecar<{ ready: boolean }>(
      '/shell/sandbox/check',
      {
        ...workspaceArgs(current),
        command: input.command,
        allowedPaths: approvals?.paths,
      },
    ).catch(() => undefined)

    if (!probe?.ready) {
      fallbackRequests.set(toolCallId, stableStringify(input))
      return true
    }
    if (!input.cwd) return false

    const result = await checkToolPaths([], current, approvals?.paths, {
      cwd: input.cwd,
    })

    return !result?.complete || result.uncovered.length > 0
  }

  async function launch(
    input: ShellJobInput,
    toolCallId: string,
    approvals: ToolApprovals | undefined,
  ) {
    const planMode = await context.isPlanMode?.()
    const requestedFallback = fallbackRequests.get(toolCallId)
    const unrestricted = isUnrestrictedAccess(approvals)

    fallbackRequests.delete(toolCallId)

    if (context.workspace && !unrestricted && !sandboxAvailable) {
      throw new ToolError('The workspace filesystem sandbox is unavailable')
    }

    if (requestedFallback !== undefined) {
      if (planMode) {
        throw new ToolError('Plan mode requires a read-only workspace sandbox')
      }
      const approved =
        requestedFallback === stableStringify(input) &&
        (await context.manuallyApproved?.({
          id: toolCallId,
          name: SHELL_TOOL_NAME,
          input,
        }))
      if (!approved)
        throw new ToolError(
          'Running the command without the sandbox requires a fresh approval.',
        )
    }

    const sandbox =
      sandboxAvailable && requestedFallback === undefined && !unrestricted
    if (input.retry && (!sandbox || planMode || docker))
      throw new ToolError('Sandbox retry is unavailable in this mode')

    const cwdGrant =
      input.cwd && !sandbox && !parseScopedPath(input.cwd).explicit
        ? [input.cwd]
        : []
    const job = {
      ...workspaceArgs(context),
      ...jobRef(context, toolCallId),
      allowedPaths: [...(approvals?.paths ?? []), ...cwdGrant],
    }

    const retryRequest = shellRetryField.safeParse(input.retry)
    if (!retryRequest.success) {
      throw new ToolError('Invalid shell retry request')
    }

    const ref =
      retryRequest.data &&
      (await requireShellReference(context, retryRequest.data.jobId))
    const retry = ref && { jobId: ref.jobId }

    return {
      job,
      options: {
        sandbox: sandbox ? (true as const) : undefined,
        readOnlyWorkspace: sandbox && planMode ? (true as const) : undefined,
        githubQuery:
          sandbox &&
          !docker &&
          !planMode &&
          hasGitHubQueryGrant(input.command, approvals?.shell)
            ? (true as const)
            : undefined,
        retry,
        bindSessionDir: shouldBindSessionDir(input.command, context),
      },
    }
  }

  const description = shellToolDescription(
    docker ? '/bin/bash' : context.shell,
    context.hasAgentHome ?? !!context.workspace?.agentHome,
  )
  const dockerDescription =
    ' Commands run in a Linux container. Use $WORKSPACE_DIR for the projected checkout. The cwd argument uses the host path.'
  return tool<ShellJobInput, ShellToolOutput, never>({
    description: docker ? description + dockerDescription : description,
    inputSchema: z.strictObject(
      sandboxAvailable && !docker
        ? { ...shellFields, retry: shellRetryField }
        : shellFields,
    ),
    needsApproval: async (input, execution) => {
      if (!input.retry) {
        if (workspaceShell && !sandboxAvailable) return false
        return sandboxAvailable
          ? needsLaunchApproval(input, context, execution.toolCallId)
          : shellNeedsApproval(input.command, context, input.cwd)
      }

      const { job, options } = await launch(
        input,
        execution.toolCallId,
        await context.approvals?.(),
      )

      if (!input.cwd || !input.description?.trim()) {
        throw new ToolError(
          'A retry requires the original working directory and a reason for running outside the sandbox',
        )
      }

      await postSidecar(
        '/shell/retry/check',
        shellLaunchRequest(job, input, options),
      )

      return true
    },
    toModelOutput: shellToModelOutput,
    execute: async function* (input, { abortSignal, toolCallId }) {
      const approvals = await approvalsForFilesystemCall(
        context,
        { id: toolCallId, name: SHELL_TOOL_NAME, input },
        (current) => needsLaunchApproval(input, current, toolCallId),
      )
      const { job, options } = await launch(input, toolCallId, approvals)

      yield* trackJob(
        executeShellJob(
          job,
          {
            ...input,
            wait_seconds: shellWaitSeconds(input.wait_seconds),
          },
          {
            abortSignal,
            ...options,
            windowDeadline: context.shellWindowDeadline,
            onStarted:
              context.bindShell &&
              ((jobId) => context.bindShell!(jobId, toolCallId, input.command)),
          },
        ),
        context,
        { command: input.command, toolCallId },
      )
    },
  })
}

async function shellCapability() {
  const info = await getSidecar<{
    sandbox?: {
      platform: string
      backend?: string
      automaticShellExecution: boolean
    }
  }>('/shell/info').catch(() => undefined)
  return info?.sandbox
}

function supportsSandboxShell(shell?: string, platform?: string) {
  if (platform === 'win32')
    return (
      !shell || /^(?:.*[\\/])?(?:cmd|powershell|pwsh)(?:\.exe)?$/i.test(shell)
    )
  return !shell || /^(?:\/bin\/)?(?:sh|bash|zsh)$/.test(shell)
}

function shouldBindSessionDir(
  command: string,
  context: WorkspaceToolContext,
): true | undefined {
  if (!context.workspace?.sessionFiles || !command.includes('SESSION_DIR'))
    return undefined
  const { complete, sessionPaths } = analyzeShellPathCandidates(command)
  return complete && sessionPaths ? true : undefined
}

export async function createShellOutputTool(context: WorkspaceToolContext) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  return tool<ShellOutputInput, ShellToolOutput, never>({
    description: TOOL_DESCRIPTIONS[SHELL_OUTPUT_TOOL_NAME],
    inputSchema: z.object(shellOutputFields),
    toModelOutput: shellToModelOutput,
    execute: async function* (input, { abortSignal }) {
      const ref = await requireShellReference(context, input.jobId)
      const { jobId } = ref
      const wait =
        input.offset === undefined ? shellWaitSeconds(input.wait_seconds) : 0
      const jobContext = workspaceArgs(context)
      if (wait > 0) await context.releaseJob?.(jobId)
      const readPosition = await context.readShellPosition?.(
        jobId,
        input.offset,
      )
      const options = {
        abortSignal,
        readPosition,
        windowDeadline: context.shellWindowDeadline,
      }
      const outputs =
        wait > 0
          ? waitForShell(
              jobContext,
              jobId,
              Date.now() + wait * 1000,
              options,
              false,
            )
          : executeShellOutput(
              jobContext,
              { ...input, jobId, wait_seconds: 0 },
              options,
            )

      yield* trackJob(withJobNumber(outputs, ref.number), context, {
        command: ref.command,
        toolCallId: ref.toolCallId,
        deferRelease: !!context.readShellPosition,
      })
    },
  })
}

export async function createKillShellTool(context: WorkspaceToolContext) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  return tool({
    description: TOOL_DESCRIPTIONS[KILL_SHELL_TOOL_NAME],
    inputSchema: z.object(killShellFields),
    execute: async ({ jobId: handle }) => {
      const { jobId } = await requireShellReference(context, handle)
      // Killing it is the agent saying it no longer wants the result
      await context.releaseJob?.(jobId)
      await killShell(workspaceArgs(context), jobId)
      return `Killed job ${handle}`
    },
  })
}

async function requireShellReference(
  context: WorkspaceToolContext,
  handle: string,
) {
  const ref = await context.findShell?.(handle)
  if (!ref) throw new ToolError(`Job ${handle} was not found in this chat.`)
  return ref
}

/**
 * Passes a shell tool's output through, then settles the job's watch by its
 * final state.
 */
export async function* trackJob(
  outputs: AsyncGenerator<ShellToolOutput>,
  context: WorkspaceToolContext,
  ref: Omit<WatchedJobRef, 'jobId'> & { deferRelease?: boolean },
): AsyncGenerator<ShellToolOutput> {
  let last: ShellToolOutput | undefined
  for await (const output of outputs) {
    last = output
    if (ref.deferRelease && output.status !== 'running') {
      await context.saveShellTerminal?.(output)
    }
    yield output
  }

  if (!last?.jobId || last.status === 'running') return
  if (last.status === 'background') {
    await context.watchJob?.({
      command: ref.command,
      toolCallId: ref.toolCallId,
      jobId: last.jobId,
    })
  } else if (!ref.deferRelease) {
    await context.releaseJob?.(last.jobId)
  }
}

/** Lets the UI find a running job's terminal without its tool output. */
function jobRef(context: WorkspaceToolContext, toolCallId: string) {
  return {
    messageId: context.messageId,
    messageCreatedAt: context.messageCreatedAt,
    toolCallId,
  }
}

async function shellNeedsApproval(
  command: string,
  context: WorkspaceToolContext,
  cwd?: string,
): Promise<boolean> {
  const approvals = await context.approvals?.()
  if (isUnrestrictedAccess(approvals)) return false
  if (!isReadOnlyShellCommand(command) && (await context.isPlanMode?.())) {
    return true
  }
  if (!isToolAutoApproved(SHELL_TOOL_NAME, { command }, approvals)) return true
  const result = await checkShellToolPaths(
    command,
    context,
    approvals?.paths,
    cwd,
  )
  return !result?.complete || result.uncovered.length > 0
}

async function* withJobNumber(
  outputs: AsyncGenerator<ShellToolOutput>,
  jobNumber: number,
) {
  for await (const output of outputs) {
    yield { ...output, jobNumber }
  }
}
