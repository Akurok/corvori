import { supportsMixedPipelineShell } from '@cv/core/shell/direct-command'
import { MIXED_PIPELINE_VERSION, type PipelineEngine, type SandboxLaunchCheck, SHELL_STAGE_DIAGNOSTICS_VERSION } from '@cv/core/shell/job-protocol'
import { shellBasename } from '@cv/core/shell/name'
import * as ToolNames from '@cv/core/tool-names'
import type { ToolApprovals } from '@cv/core/types/tools'
import { isCanonicalPathAllowed, pathApprovalStatus } from '@cv/core/workspace/path-policy'
import { ToolError } from '../../errors'
import { isReadOnlyShellCommand, isToolAutoApproved, isUnrestrictedAccess } from '../../lib/tool/approval'
import { projectKey, type ShellPathAccess } from '../../lib/tool/shellPathApproval'
import { getSidecar, postSidecar } from '../sidecar'
import { workspaceArgs, type WorkspaceToolContext } from './context'
import { checkShellToolPaths, checkToolPaths } from './paths'
import type { ShellJobInput } from './shell'

export class ShellSandboxScopeError extends ToolError {}

/** Bind a manual decision to its reviewed directory and the current shell. */
export function applyShellPathAccess(
  access: ShellPathAccess,
  approvals: ToolApprovals | undefined,
  context: WorkspaceToolContext,
  shell: string | undefined,
) {
  if (access.shell !== shell || access.workspace !== projectKey(context.workspace)) {
    throw new ToolError('The shell or workspace changed after approval')
  }
  const { cwd, prefixes } = access
  if (access.once) {
    return {
      ...approvals,
      paths: [...(approvals?.paths ?? []), cwd],
      shell: [...new Set([...(approvals?.shell ?? []), ...prefixes])],
    }
  }
  const granted = isCanonicalPathAllowed(cwd, approvals?.paths ?? [])
    && prefixes.every(prefix => approvals?.shell?.includes(prefix))
  if (!granted) throw new ToolError('The shell or path approval has changed')
  return approvals
}

export async function workspaceSandbox(shell?: string) {
  const query = shell ? '?' + new URLSearchParams({ shell }).toString() : ''
  const info = await getSidecar<{
    shell?: string
    selectedShell?: string
    sandbox?: {
      platform: string
      backend?: string
      automaticShellExecution: boolean
      mixedPipelineVersion?: number
      stageDiagnosticsVersion?: number
      oneTimeCwdGrant?: true
      pipelineEngines?: PipelineEngine[]
    }
  }>('/shell/info' + query).catch(() => undefined)

  const capability = info?.sandbox
  const docker = capability?.backend === 'docker'
  const resolvedShell = shell ?? info?.shell
  const engine = capability?.mixedPipelineVersion === MIXED_PIPELINE_VERSION
    && capability.pipelineEngines?.find((entry) =>
      resolvedShell === entry.path
      || (!!resolvedShell && !/[\\/]/.test(resolvedShell)
        && shellBasename(resolvedShell) === entry.name)
    )
  const available = capability?.automaticShellExecution === true
    && (docker || !!engine || supportsSandboxShell(shell, capability.platform))
  const mixedPipeline = available && !docker && !!resolvedShell
    && capability.mixedPipelineVersion === MIXED_PIPELINE_VERSION
    && (!!engine
      || supportsMixedPipelineShell(resolvedShell, capability.platform))

  return {
    available,
    docker,
    mixedPipeline,
    qualified: !!engine && mixedPipeline,
    trackStages: mixedPipeline
      && capability.stageDiagnosticsVersion === SHELL_STAGE_DIAGNOSTICS_VERSION,
    oneTimeCwdGrant: available && capability?.oneTimeCwdGrant === true,
    backend: capability?.backend ?? capability?.platform,
    shell: resolvedShell,
    effectiveShell: info?.selectedShell,
  }
}

/** Evaluates a fresh launch without spending or recording a manual approval. */
export async function shellLaunchPolicy(
  input: ShellJobInput,
  current: WorkspaceToolContext,
  sandboxAvailable: boolean,
  approvals?: ToolApprovals,
) {
  if (!sandboxAvailable || (await current.isPlanMode?.())) {
    return await shellNeedsApproval(input.cmd, current, input.cwd)
      ? 'approval'
      : 'allow'
  }

  const directory = input.cwd
    ? await checkToolPaths([], current, approvals?.paths, { cwd: input.cwd })
    : undefined
  const cwd = directory?.resolved[0]?.absolutePath
  const pathStatus = pathApprovalStatus(directory ?? null)
  const review = cwd && pathStatus === 'paths'
    ? { cwd }
    : undefined
  const covered = directory?.complete && !directory.uncovered.length
  const allowedPaths = review
    ? [...(approvals?.paths ?? []), review.cwd]
    : approvals?.paths
  // Test the same directory and grant that the sandbox would use after approval.
  const probe = await postSidecar<SandboxLaunchCheck>(
    '/shell/sandbox/check',
    {
      ...workspaceArgs(current),
      command: input.cmd,
      cwd: covered || review ? input.cwd : undefined,
      allowedPaths,
    },
  ).catch(() => undefined)

  if (probe && !probe.ready && probe.scopeError) {
    return { scopeError: probe.scopeError }
  }
  if (!probe?.ready) {
    return review
      ? {
        scopeError: 'The sandbox could not validate the requested directory. '
          + 'Choose another working directory.',
      }
      : 'fallback'
  }
  if (!input.cwd || covered) return 'allow'
  return review ?? 'approval'
}

function supportsSandboxShell(shell?: string, platform?: string) {
  if (platform === 'win32') {
    return (
      !shell || /^(?:.*[\\/])?(?:cmd|powershell|pwsh)(?:\.exe)?$/i.test(shell)
    )
  }
  return !shell || /^(?:\/bin\/)?(?:sh|bash|zsh)$/.test(shell)
}

export async function shellNeedsApproval(
  command: string,
  context: WorkspaceToolContext,
  cwd?: string,
): Promise<boolean> {
  const approvals = await context.approvals?.()

  if (isUnrestrictedAccess(approvals)) {
    return false
  }
  if (!isReadOnlyShellCommand(command) && (await context.isPlanMode?.())) {
    return true
  }
  if (!isToolAutoApproved(ToolNames.SHELL_TOOL_NAME, { cmd: command }, approvals)) {
    return true
  }

  const result = await checkShellToolPaths(
    command,
    context,
    approvals?.paths,
    cwd,
  )

  return !result?.complete || result.uncovered.length > 0
}
