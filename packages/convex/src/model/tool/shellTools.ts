import { normalizeToolDescription } from '@cv/core/approval-presentation'
import { requestsHostShell } from '@cv/core/shell/access-request'
import { hasShellPrefixGrant, literalPowerShellCandidate, literalShellStages, mixedShellStages } from '@cv/core/shell/direct-command'
import { scopedShellOperands } from '@cv/core/shell/scoped-operands'
import { stableStringify } from '@cv/core/stable-json'
import * as ToolNames from '@cv/core/tool-names'
import { shellToolDescription, TOOL_DESCRIPTIONS } from '@cv/core/types'
import type { ShellToolOutput, ToolApprovals } from '@cv/core/types/tools'
import { isScopedPath } from '@cv/core/workspace/scoped-path'

import { ToolError } from '../../errors'
import { isReadOnlyShellCommand, isUnrestrictedAccess } from '../../lib/tool/approval'
import { exactShellKey } from '../../lib/tool/shellHostApproval'
import type { ShellPathAccess } from '../../lib/tool/shellPathApproval'
import { type WatchedJobRef, workspaceArgs, type WorkspaceToolContext } from './context'
import { approvalsForFilesystemCall } from './filesystemApprovals'
import { bindPathArguments } from './mcpArguments'
import type { McpOperationContext } from './mcpOperation'
import { resolveScopedArguments } from './scopedArguments'
import { executeShellJob, executeShellOutput, killShell, type ShellJobInput, type ShellOutputInput, shellToModelOutput } from './shell'
import { authorizeShellAccess, hasReviewableTargets, shellAccessReview } from './shellAccessReview'
import { killShellFields, shellFields, shellOutputFields, shellSandboxField } from './shellFields'
import { createHostShellLaunch } from './shellHostLaunch'
import { ShellSandboxScopeError, workspaceSandbox } from './shellLaunchPolicy'
import { shouldBindSessionDir } from './shellSessionDir'
import { shellWaitSeconds, waitForShell } from './shellTimedWait'

export async function createShellTool(
  context: WorkspaceToolContext,
  binding?: Pick<McpOperationContext, 'ctx' | 'execution' | 'messageId'>,
) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])

  const workspaceShell = !!context.workspace
  const {
    available: sandboxAvailable,
    availability,
    mixedPipeline,
    trackStages,
    qualified,
    shell: hostShell,
    effectiveShell,
  } = workspaceShell
    ? context.sandbox ?? await workspaceSandbox(context.shell)
    : {
      available: false,
      availability: undefined,
      mixedPipeline: false,
      trackStages: false,
      qualified: false,
      shell: context.shell,
      effectiveShell: undefined,
    }

  const hostLaunch = createHostShellLaunch({
    context,
    shell: effectiveShell ?? hostShell,
    qualified,
  })
  context.shellPolicy?.({
    available: sandboxAvailable,
    status: availability?.status,
    network: !!context.allowSandboxNetworkAccess,
  })

  async function checkAliases(input: ShellJobInput, toolCallId: string) {
    const operands = scopedShellOperands(input.cmd, hostShell)
    const paths = [...new Set(operands.map(({ path }) => path))]
    if (input.cwd && isScopedPath(input.cwd) && !paths.includes(input.cwd)) {
      paths.push(input.cwd)
    }
    if (!paths.length || !binding) return
    const resolved = await resolveScopedArguments(binding.ctx, binding.execution, paths,
      (await context.approvals?.())?.paths, { inspect: true, inspectSensitive: true })
    const saved = {
      toolCallId,
      target: ['shell', hostShell],
      input,
      args: resolved.map(({ path }) => path),
      authority: resolved.map(({ authority }) => authority),
    }
    return {
      targets: paths.map((alias, index) => ({
        alias,
        target: resolved[index]!.path,
      })),
      bind: (create: boolean) => bindPathArguments(binding, saved, create),
    }
  }

  function hasHostPrefix(input: ShellJobInput, approvals?: ToolApprovals) {
    // The sidecar validates newly qualified commands with the selected engine.
    if (
      qualified && !context.allowInteractiveShells
      && input.cmd.includes('|')
      && literalPowerShellCandidate(input.cmd)
    ) return false
    return workspaceShell
      && hasShellPrefixGrant(input.cmd, approvals?.shell, hostShell)
  }

  async function hasExactGrant(input: ShellJobInput, approvals?: ToolApprovals) {
    if (!workspaceShell || !effectiveShell) return false
    const keys = approvals?.shellExact
    if (!keys?.length) return false
    return keys.includes(await exactShellKey(input.cmd, effectiveShell))
  }

  function unrestrictedByDefault(approvals?: ToolApprovals) {
    return isUnrestrictedAccess(approvals) || availability?.status === 'unsupported'
  }

  async function needsLaunchApproval(
    input: ShellJobInput,
    current: WorkspaceToolContext,
    toolCallId: string,
  ) {
    current.shellPathReviews?.delete(toolCallId)
    const approvals = await current.approvals?.()
    const planMode = await current.isPlanMode?.()
    const canUseHost = input.sandbox !== true && !planMode
    if (canUseHost && unrestrictedByDefault(approvals)) return false
    if (!sandboxAvailable) {
      const granted = canUseHost && !hasReviewableTargets(input)
        && (hasHostPrefix(input, approvals) || await hasExactGrant(input, approvals))
      if (granted) return false
      throw new ShellSandboxScopeError('The workspace filesystem sandbox is unavailable')
    }
    const reviewed = await shellAccessReview(
      input,
      current,
      approvals,
      hostShell,
      toolCallId,
    )
    return reviewed || (!!planMode && !isReadOnlyShellCommand(input.cmd))
  }

  async function launch(
    input: ShellJobInput,
    toolCallId: string,
    approvals: ToolApprovals | undefined,
    access?: ShellPathAccess,
  ) {
    const planMode = await context.isPlanMode?.()
    const forced = input.sandbox === true || !!access
    const unrestricted = unrestrictedByDefault(approvals)
    const canUseHost = !forced && !planMode
    const exactApproved = canUseHost && await hasExactGrant(input, approvals)
    const hostApproved = canUseHost && (
      unrestricted || exactApproved || hasHostPrefix(input, approvals)
    )
    const sandbox = !!context.workspace && !hostApproved
    if (sandbox && !sandboxAvailable) {
      throw new ShellSandboxScopeError('The workspace filesystem sandbox is unavailable')
    }
    // A saved command grant has no authority over a direct sensitive request.
    const authorize = sandbox || !unrestricted
    const grants = authorize
      ? await authorizeShellAccess(input, context, approvals, hostShell, access)
      : {}
    if (access?.once && context.claimHostShell) {
      const claimed = await context.claimHostShell({
        id: toolCallId,
        name: ToolNames.SHELL_TOOL_NAME,
        input,
      }, stableStringify(access))
      if (!claimed) throw new ToolError('This shell access request has expired')
    }
    const job = {
      ...workspaceArgs(context),
      allowSandboxNetworkAccess: context.allowSandboxNetworkAccess,
      ...(exactApproved && { shell: effectiveShell }),
      allowedPaths: approvals?.paths,
    }

    const canSplit = mixedPipeline && sandbox && !planMode
      && !forced && !context.allowInteractiveShells
    const track = sandbox && !planMode && !context.allowInteractiveShells
    const staged = trackStages && hostShell && track
      ? literalShellStages(input.cmd, canSplit ? approvals?.shell ?? [] : [], hostShell)
      : undefined
    const mixed = canSplit && !staged
      ? mixedShellStages(input.cmd, approvals?.shell, hostShell)
      : undefined
    const prefixes = staged?.matchingPrefixes ?? mixed?.matchingPrefixes

    return {
      job,
      options: {
        sandbox: sandbox ? (true as const) : undefined,
        readOnlyWorkspace: sandbox && planMode ? (true as const) : undefined,
        mixedPipelinePrefixes: canSplit && qualified
          ? approvals?.shell
          : canSplit && prefixes?.length
          ? prefixes
          : undefined,
        trackShellStages: staged ? (true as const) : undefined,
        ...grants,
        bindSessionDir: shouldBindSessionDir(input.cmd, context),
      },
    }
  }

  const description = shellToolDescription(context.shell)
  const fields = { ...shellFields, sandbox: shellSandboxField }

  return tool<ShellJobInput, ShellToolOutput, never>({
    description,
    inputSchema: z.preprocess(normalizeToolDescription, z.strictObject(fields)),
    needsApproval: async (input, execution) => {
      const id = execution?.toolCallId ?? ''
      const aliases = await checkAliases(input, id)
      if (requestsHostShell(input)) {
        await hostLaunch.review(input, id, aliases?.targets)
        await aliases?.bind(true)
        return true
      }
      const needed = await needsLaunchApproval(input, context, id)
      await aliases?.bind(needed)
      return needed
    },
    toModelOutput: shellToModelOutput,
    execute: async function*(input, { abortSignal, toolCallId }) {
      const aliases = await checkAliases(input, toolCallId)
      await aliases?.bind(false)
      const call = { id: toolCallId, name: ToolNames.SHELL_TOOL_NAME, input }
      const hostRequest = requestsHostShell(input)
      if (context.pathApprovedCalls?.has(toolCallId)) {
        throw new ToolError('A directory grant cannot approve a shell command')
      }
      const policy = await context.pathPolicy?.(call)
      const access = policy?.shellAccess
      const ordinaryLaunch = async () => {
        const approvals = policy && (policy.manuallyApproved || !context.taskApprovals)
          ? policy.approvals
          : await approvalsForFilesystemCall(
            context,
            call,
            (current) => needsLaunchApproval(input, current, toolCallId),
          )
        return launch(input, toolCallId, approvals, access)
      }
      const invocation = hostRequest
        ? await hostLaunch.approved(input, toolCallId, policy)
        : await ordinaryLaunch()
      const { job, options } = invocation
      const scopedPaths = access && input.cwd
        ? [{ alias: input.cwd, target: access.cwd }, ...(aliases?.targets ?? [])]
        : aliases?.targets

      yield* trackJob(
        executeShellJob(
          { ...job, ...jobRef(context, toolCallId) },
          {
            ...input,
            wait: shellWaitSeconds(input.wait),
          },
          {
            abortSignal,
            ...options,
            scopedPaths,
            windowDeadline: context.shellWindowDeadline,
            onStarted: context.bindShell
              && ((jobId) => context.bindShell!(jobId, toolCallId, input.cmd)),
          },
        ),
        context,
        { command: input.cmd, toolCallId },
      )
    },
  })
}

export async function createShellOutputTool(context: WorkspaceToolContext) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])
  return tool<ShellOutputInput, ShellToolOutput, never>({
    description: TOOL_DESCRIPTIONS[ToolNames.SHELL_OUTPUT_TOOL_NAME],
    inputSchema: z.strictObject(shellOutputFields),
    toModelOutput: shellToModelOutput,
    execute: async function*(input, { abortSignal }) {
      const ref = await requireShellReference(context, input.jobId)
      const { jobId } = ref
      const wait = input.offset === undefined
        ? shellWaitSeconds(input.wait)
        : 0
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
      const outputs = wait > 0
        ? waitForShell(
          jobContext,
          jobId,
          Date.now() + wait * 1000,
          options,
          false,
        )
        : executeShellOutput(
          jobContext,
          { ...input, jobId, wait: 0 },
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
    description: TOOL_DESCRIPTIONS[ToolNames.KILL_SHELL_TOOL_NAME],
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

async function* withJobNumber(
  outputs: AsyncGenerator<ShellToolOutput>,
  jobNumber: number,
) {
  for await (const output of outputs) {
    yield { ...output, jobNumber }
  }
}
