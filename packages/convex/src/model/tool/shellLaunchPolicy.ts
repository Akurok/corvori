import * as ToolNames from '@cv/core/tool-names'
import { supportsMixedPipelineShell } from '@cv/core/shell/direct-command'
import { MIXED_PIPELINE_VERSION, type PipelineEngine } from '@cv/core/shell/job-protocol'
import { shellBasename } from '@cv/core/shell/name'
import type { ToolApprovals } from '@cv/core/types/tools'
import { isReadOnlyShellCommand, isToolAutoApproved, isUnrestrictedAccess } from '../../lib/tool/approval'
import { getSidecar, postSidecar } from '../sidecar'
import { workspaceArgs, type WorkspaceToolContext } from './context'
import { checkShellToolPaths, checkToolPaths } from './paths'
import type { ShellJobInput } from './shell'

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

  const probe = await postSidecar<{ ready: boolean }>(
    '/shell/sandbox/check',
    {
      ...workspaceArgs(current),
      command: input.cmd,
      allowedPaths: approvals?.paths,
    },
  ).catch(() => undefined)

  if (!probe?.ready) {
    return 'fallback'
  }
  if (!input.cwd) return 'allow'

  const result = await checkToolPaths([], current, approvals?.paths, {
    cwd: input.cwd,
  })

  return !result?.complete || result.uncovered.length > 0 ? 'approval' : 'allow'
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
