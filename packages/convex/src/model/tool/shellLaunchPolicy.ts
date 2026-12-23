import { supportsMixedPipelineShell } from '@cv/core/shell/direct-command'
import { MIXED_PIPELINE_VERSION, type PipelineEngine, type SandboxAvailability, type SandboxLaunchCheck, SHELL_STAGE_DIAGNOSTICS_VERSION } from '@cv/core/shell/job-protocol'
import { shellBasename } from '@cv/core/shell/name'
import type { ToolApprovals } from '@cv/core/types/tools'
import { ToolError } from '../../errors'
import { getSidecar, postSidecar } from '../sidecar'
import { workspaceArgs, type WorkspaceToolContext } from './context'
import type { ShellJobInput } from './shell'

export class ShellSandboxScopeError extends ToolError {}

export async function workspaceSandbox(shell?: string) {
  const query = shell ? '?' + new URLSearchParams({ shell }).toString() : ''
  const info = await getSidecar<{
    shell?: string
    selectedShell?: string
    sandbox?: {
      platform: string
      availability?: SandboxAvailability
      mixedPipelineVersion?: number
      stageDiagnosticsVersion?: number
      pipelineEngines?: PipelineEngine[]
    }
  }>('/shell/info' + query).catch(() => undefined)

  const capability = info?.sandbox
  const availability = capability?.availability ?? {
    status: 'unavailable' as const,
    detail: 'The sidecar sandbox is unavailable',
  }
  const resolvedShell = shell ?? info?.shell
  const engine = capability?.mixedPipelineVersion === MIXED_PIPELINE_VERSION
    && capability.pipelineEngines?.find((entry) =>
      resolvedShell === entry.path
      || (!!resolvedShell && !/[\\/]/.test(resolvedShell)
        && shellBasename(resolvedShell) === entry.name)
    )
  const available = availability.status === 'available'
    && (!!engine || supportsSandboxShell(shell, capability?.platform))
  const mixedPipeline = available && !!resolvedShell
    && capability?.mixedPipelineVersion === MIXED_PIPELINE_VERSION
    && (!!engine
      || supportsMixedPipelineShell(resolvedShell, capability.platform))

  return {
    available,
    availability,
    mixedPipeline,
    qualified: !!engine && mixedPipeline,
    trackStages: mixedPipeline
      && capability.stageDiagnosticsVersion === SHELL_STAGE_DIAGNOSTICS_VERSION,
    shell: resolvedShell,
    effectiveShell: info?.selectedShell,
  }
}

export async function reviewSandboxLaunch(
  input: ShellJobInput,
  context: WorkspaceToolContext,
  approvals?: ToolApprovals,
) {
  const probe = await postSidecar<SandboxLaunchCheck>('/shell/sandbox/check', {
    ...workspaceArgs(context),
    command: input.cmd,
    cwd: input.cwd,
    allowedPaths: approvals?.paths,
  }).catch(() => undefined)

  if (!probe?.ready) {
    throw new ShellSandboxScopeError(
      probe?.scopeError ?? 'The workspace filesystem sandbox is unavailable',
    )
  }
  if (typeof probe.cwd !== 'string' || !Array.isArray(probe.sensitivePaths)) {
    throw new ShellSandboxScopeError(
      'The sidecar returned an incomplete shell access review',
    )
  }
  return { cwd: probe.cwd, sensitivePaths: probe.sensitivePaths }
}

function supportsSandboxShell(shell?: string, platform?: string) {
  if (platform === 'win32') {
    return (
      !shell || /^(?:.*[\\/])?(?:cmd|powershell|pwsh)(?:\.exe)?$/i.test(shell)
    )
  }
  return !shell || /^(?:\/(?:usr\/)?bin\/)?(?:sh|bash|zsh)$/.test(shell)
}
