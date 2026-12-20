import { normalizeToolDescription } from '@cv/core/approval-presentation'
import { hasShellPrefixGrant, literalPowerShellCandidate, literalShellStages, mixedShellStages } from '@cv/core/shell/direct-command'
import { scopedShellOperands } from '@cv/core/shell/scoped-operands'
import { stableStringify } from '@cv/core/stable-json'
import * as ToolNames from '@cv/core/tool-names'
import { shellToolDescription, TOOL_DESCRIPTIONS } from '@cv/core/types'
import type { ShellToolOutput, ToolApprovals } from '@cv/core/types/tools'
import { isScopedPath, parseScopedPath } from '@cv/core/workspace/scoped-path'

import { ToolError } from '../../errors'
import { analyzeShellPathCandidates, isUnrestrictedAccess } from '../../lib/tool/approval'
import { projectKey, type ShellPathAccess, shellPathPrefixes } from '../../lib/tool/shellPathApproval'
import { exactShellKey } from '../../lib/tool/shellRetryApproval'
import { postSidecar } from '../sidecar'
import { type WatchedJobRef, workspaceArgs, type WorkspaceToolContext } from './context'
import { approvalsForFilesystemCall } from './filesystemApprovals'
import { bindPathArguments } from './mcpArguments'
import type { McpOperationContext } from './mcpOperation'
import { resolveScopedArguments } from './scopedArguments'
import { executeShellJob, executeShellOutput, killShell, type ShellJobInput, shellLaunchRequest, type ShellOutputInput, shellToModelOutput } from './shell'
import { killShellFields, shellFields, shellOutputFields, shellRetryField } from './shellFields'
import { applyShellPathAccess, shellLaunchPolicy, shellNeedsApproval, ShellSandboxScopeError, workspaceSandbox } from './shellLaunchPolicy'
import { shellWaitSeconds, waitForShell } from './shellTimedWait'

const dockerDescription =
  ' Commands run in a Linux container. Use $WORKSPACE_DIR for the projected'
  + ' checkout. The cwd argument uses the host path.'

export async function createShellTool(
  context: WorkspaceToolContext,
  binding?: Pick<McpOperationContext, 'ctx' | 'execution' | 'messageId'>,
) {
  const [{ tool }, { z }] = await Promise.all([import('ai'), import('zod')])

  const fallbackRequests = new Map<string, string>()

  const workspaceShell = !!(context.workspace && context.findShell)
  const {
    available: sandboxAvailable,
    docker,
    mixedPipeline,
    stageRetry,
    retryCwdGrant,
    qualified,
    shell: hostShell,
    effectiveShell,
  } = workspaceShell
    ? await workspaceSandbox(context.shell)
    : {
      available: false,
      docker: false,
      mixedPipeline: false,
      stageRetry: false,
      retryCwdGrant: false,
      qualified: false,
      shell: context.shell,
      effectiveShell: undefined,
    }

  async function checkAliases(input: ShellJobInput, toolCallId: string) {
    const operands = scopedShellOperands(input.cmd, docker ? 'sh' : hostShell)
    const paths = [...new Set(operands.map(({ path }) => path))]
    if (input.cwd && isScopedPath(input.cwd) && !paths.includes(input.cwd)) {
      paths.push(input.cwd)
    }
    if (!paths.length || !binding) return
    const resolved = await resolveScopedArguments(binding.ctx, binding.execution, paths,
      (await context.approvals?.())?.paths, true)
    const saved = {
      toolCallId,
      target: ['shell', hostShell, docker],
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
    return workspaceShell && !input.retry
      && hasShellPrefixGrant(input.cmd, approvals?.shell, hostShell)
  }

  async function hasExactGrant(input: ShellJobInput, approvals?: ToolApprovals) {
    if (!workspaceShell || docker || input.retry || !effectiveShell) return false
    const keys = approvals?.shellExact
    if (!keys?.length) return false
    return keys.includes(await exactShellKey(input.cmd, effectiveShell))
  }

  async function needsLaunchApproval(
    input: ShellJobInput,
    current: WorkspaceToolContext,
    toolCallId: string,
  ) {
    fallbackRequests.delete(toolCallId)
    current.shellPathReviews?.delete(toolCallId)
    if (input.retry) return true

    const approvals = await current.approvals?.()
    if (isUnrestrictedAccess(approvals)) return false

    const granted = hasHostPrefix(input, approvals)
      || await hasExactGrant(input, approvals)
    if (granted && !await current.isPlanMode?.()) {
      return false
    }
    if (workspaceShell && !sandboxAvailable) return false

    const decision = await shellLaunchPolicy(
      input,
      current,
      sandboxAvailable,
      approvals,
    )
    if (decision === 'fallback') {
      fallbackRequests.set(toolCallId, stableStringify(input))
    }
    if (typeof decision !== 'object') return decision !== 'allow'
    if ('scopeError' in decision) {
      throw new ShellSandboxScopeError(decision.scopeError)
    }
    if (hostShell && !docker) {
      current.shellPathReviews?.set(toolCallId, {
        cwd: decision.cwd,
        shell: hostShell,
        workspace: projectKey(current.workspace),
        prefixes: mixedPipeline && !current.allowInteractiveShells
          ? shellPathPrefixes(input.cmd, hostShell, approvals?.shell, qualified)
          : [],
      })
    }
    return true
  }

  async function launch(
    input: ShellJobInput,
    toolCallId: string,
    approvals: ToolApprovals | undefined,
    access?: ShellPathAccess,
  ) {
    const planMode = await context.isPlanMode?.()
    const requestedFallback = fallbackRequests.get(toolCallId)
    if (access) {
      const cannotSplit = !mixedPipeline || context.allowInteractiveShells
      if (requestedFallback || planMode || (access.prefixes.length && cannotSplit)) {
        throw new ToolError('Shell execution mode changed after approval')
      }
      approvals = applyShellPathAccess(access, approvals, context, hostShell)
    }
    const pathApproved = context.pathApprovedCalls?.has(toolCallId)
    const exactApproved = !pathApproved && !planMode
      && await hasExactGrant(input, approvals)
    const hostApproved = !pathApproved && (
      isUnrestrictedAccess(approvals)
      || exactApproved
      || (!planMode && hasHostPrefix(input, approvals))
    )

    fallbackRequests.delete(toolCallId)

    if (context.workspace && !hostApproved && !sandboxAvailable) {
      throw new ToolError('The workspace filesystem sandbox is unavailable')
    }

    if (requestedFallback !== undefined) {
      if (planMode) {
        throw new ToolError('Plan mode requires a read-only workspace sandbox')
      }

      const approved = requestedFallback === stableStringify(input)
        && (await context.manuallyApproved?.({
          id: toolCallId,
          name: ToolNames.SHELL_TOOL_NAME,
          input,
        }))
      if (!approved) {
        throw new ToolError(
          'Running the command without the sandbox requires re-approval',
        )
      }
    }

    const sandbox = sandboxAvailable && requestedFallback === undefined
      && !hostApproved

    if (input.retry && (!sandbox || planMode || docker)) {
      throw new ToolError('Sandbox retry is unavailable in this mode')
    }

    if (!sandbox && pathApproved) {
      throw new ToolError('A remembered path requires a sandboxed command')
    }

    const cwdGrant = input.cwd && !sandbox && !parseScopedPath(input.cwd).explicit
      ? [input.cwd]
      : []
    const job = {
      ...workspaceArgs(context),
      allowSandboxNetworkAccess: context.allowSandboxNetworkAccess,
      ...(exactApproved && { shell: effectiveShell }),
      ...jobRef(context, toolCallId),
      allowedPaths: [...(approvals?.paths ?? []), ...cwdGrant],
    }

    const retryRequest = shellRetryField.safeParse(input.retry)
    if (!retryRequest.success) {
      throw new ToolError('Invalid shell retry request')
    }

    const ref = retryRequest.data
      && (await requireShellReference(context, retryRequest.data.jobId))
    const retry = ref && { jobId: ref.jobId }
    const canSplit = mixedPipeline && sandbox && !planMode && !retry
      && !pathApproved && !context.allowInteractiveShells
    const staged = stageRetry && hostShell && (canSplit || retry)
      ? literalShellStages(input.cmd, approvals?.shell ?? [], hostShell)
      : undefined
    const legacy = canSplit && !staged
      ? mixedShellStages(input.cmd, approvals?.shell, hostShell)
      : undefined
    const prefixes = staged?.matchingPrefixes ?? legacy?.matchingPrefixes

    return {
      job,
      options: {
        sandbox: sandbox ? (true as const) : undefined,
        readOnlyWorkspace: sandbox && planMode ? (true as const) : undefined,
        mixedPipelinePrefixes: canSplit && qualified
          ? approvals?.shell
          : prefixes?.length
          ? prefixes
          : undefined,
        trackShellStages: staged && !retry ? (true as const) : undefined,
        oneTimeCwd: sandbox && retryCwdGrant && access?.once ? access.cwd : undefined,
        retry,
        bindSessionDir: shouldBindSessionDir(input.cmd, context),
      },
    }
  }

  const description = shellToolDescription(docker ? '/bin/bash' : context.shell)
  const fields = sandboxAvailable && !docker
    ? { ...shellFields, retry: shellRetryField }
    : shellFields

  return tool<ShellJobInput, ShellToolOutput, never>({
    description: docker ? description + dockerDescription : description,
    inputSchema: z.preprocess(normalizeToolDescription, z.strictObject(fields)),
    needsApproval: async (input, execution) => {
      const aliases = await checkAliases(input, execution?.toolCallId ?? '')
      if (!input.retry) {
        const needsApproval = workspaceShell
          ? await needsLaunchApproval(input, context, execution.toolCallId)
          : await shellNeedsApproval(input.cmd, context, input.cwd)
        await aliases?.bind(needsApproval)
        return needsApproval
      }

      const { job, options } = await launch(
        input,
        execution.toolCallId,
        await context.approvals?.(),
      )

      requireRetryFields(input)

      await postSidecar(
        '/shell/retry/check',
        shellLaunchRequest(job, input, {
          ...options,
          scopedPaths: aliases?.targets,
        }),
      )

      await aliases?.bind(true)

      return true
    },
    toModelOutput: shellToModelOutput,
    execute: async function*(input, { abortSignal, toolCallId }) {
      const aliases = await checkAliases(input, toolCallId)
      await aliases?.bind(false)
      const call = { id: toolCallId, name: ToolNames.SHELL_TOOL_NAME, input }
      const checkDirectory = input.cwd && !input.retry
        && !context.pathApprovedCalls?.has(toolCallId)
      const policy = checkDirectory ? await context.pathPolicy?.(call) : undefined
      const approvals = policy && (policy.manuallyApproved || !context.taskApprovals)
        ? policy.approvals
        : await approvalsForFilesystemCall(
          context,
          call,
          (current) => needsLaunchApproval(input, current, toolCallId),
        )
      const access = policy?.shellAccess
      const { job, options } = await launch(input, toolCallId, approvals, access)
      const scopedPaths = access && input.cwd
        ? [{ alias: input.cwd, target: access.cwd }, ...(aliases?.targets ?? [])]
        : aliases?.targets

      yield* trackJob(
        executeShellJob(
          job,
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

function requireRetryFields(input: ShellJobInput) {
  const missingCwd = !input.cwd
  const missingDesc = !input.desc?.trim()
  if (missingCwd && missingDesc) {
    throw new ToolError(
      'A retry requires cwd (the original working directory) and desc (why it needs to run outside the sandbox)',
    )
  }
  if (missingCwd) {
    throw new ToolError(
      'A retry requires cwd set to the absolute working directory of the failed job',
    )
  }
  if (missingDesc) {
    throw new ToolError(
      'A retry requires desc explaining why the command needs to run outside the sandbox',
    )
  }
}

function shouldBindSessionDir(
  command: string,
  context: WorkspaceToolContext,
): true | undefined {
  if (!context.workspace?.sessionFiles || !command.includes('SESSION_DIR')) {
    return undefined
  }
  const { complete, sessionPaths } = analyzeShellPathCandidates(command)
  return complete && sessionPaths ? true : undefined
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
