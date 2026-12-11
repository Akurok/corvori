import { hasShellPrefixGrant, mixedShellPipeline, supportsMixedPipelineShell } from '@cv/core/shell/direct-command'

import type { PipelineEngine } from '@cv/core/shell/job-protocol'
import type { StartShellJobInput } from './job-protocol'
import { prepareShellLaunch, type ShellLaunch } from './launch'
import { pipelineEngine, qualifiedEngines } from './pipeline-engines'
import { spawnPipeline } from './pipeline-process'
import { BOUNDARY_FAILURE, powerShellPipeline } from './powershell/pipeline'
import { type ShellJobProcess, spawnJob } from './pty'
import { windowsDockerFallback } from './sandbox/docker-preview'
import { preparePreview, type SandboxPreview } from './sandbox/preview'
import { shellPath, withBoundSessionDir } from './system-shell'

type JobSandbox = Pick<SandboxPreview, 'backend' | 'cleanup' | 'publish'> & {
  tags: string[]
}

type LaunchedJob = {
  proc: ShellJobProcess
  sandbox?: JobSandbox
}

type MixedPipeline = {
  stages: { host: boolean; command: string }[]
  shell: string
  boundaryFailure?: number
}

async function requestedPipeline(
  input: StartShellJobInput,
  roots: string[],
  qualifying?: PipelineEngine,
) {
  if (!input.sandbox || !input.mixedPipelinePrefixes?.length) {
    return
  }
  if (input.readOnlyWorkspace || input.retry || input.allowInteractiveShells) {
    return
  }
  if (windowsDockerFallback()) {
    return
  }

  const selected = input.shell || shellPath()
  const grants = input.mixedPipelinePrefixes
  const engine = await pipelineEngine(selected, [
    ...roots,
    ...(input.grantedPaths ?? []),
  ])
  if (engine && engine !== qualifying && !qualifiedEngines.has(engine)) return

  if (engine && process.platform === 'win32') {
    const runtime = (process.versions.bun && process.env.NODE_BINARY)
      || process.execPath
    const stages = await powerShellPipeline(engine.path, engine.version, input.command,
      grants, runtime, engine.nativeBytePipes)
    if (stages) {
      return { shell: engine.path, stages, boundaryFailure: BOUNDARY_FAILURE }
    }
    return
  }

  const shell = engine?.path ?? shellPath(selected)
  if (!engine && !supportsMixedPipelineShell(shell, process.platform)) {
    return
  }
  if (engine && hasShellPrefixGrant(input.command, grants, shell, true)) {
    return { shell, stages: [{ host: true, command: input.command }] }
  }

  const pipeline = mixedShellPipeline(input.command, grants, shell)

  return pipeline && { stages: pipeline.stages, shell }
}

function boundCommand(input: StartShellJobInput) {
  return input.boundSessionDir
    ? withBoundSessionDir(input.command, input.boundSessionDir)
    : input.command
}

/** Prepare every stage before any stage executes. */
export async function launchPipeline(
  input: StartShellJobInput,
  roots: string[],
  pipeline: MixedPipeline,
  signal?: AbortSignal,
): Promise<LaunchedJob> {
  const launches: ShellLaunch[] = []
  const previews: SandboxPreview[] = []
  const cleanup = async () => {
    const results = await Promise.allSettled(
      previews.map((job) => job.cleanup()),
    )
    if (results.some((result) => result.status === 'rejected')) {
      console.error('Failed to clean up mixed pipeline sandbox stage')
    }
  }

  try {
    for (const stage of pipeline.stages) {
      signal?.throwIfAborted()
      const current = {
        ...input,
        shell: pipeline.shell,
        command: stage.command,
      }
      const preview = stage.host
        ? undefined
        : await preparePreview(current, roots)
      if (preview) previews.push(preview)

      launches.push(prepareShellLaunch({
        ...current,
        command: boundCommand(current),
        prepared: preview?.prepared,
      }))
    }

    signal?.throwIfAborted()
    const proc = await spawnPipeline(launches, pipeline.boundaryFailure)
    const tags = previews.flatMap((preview) => preview.tag ? [preview.tag] : [])
    return { proc, sandbox: previews.length ? { tags, cleanup } : undefined }
  } catch (error) {
    await cleanup()
    throw error
  }
}

export async function launchShellJob(
  input: StartShellJobInput,
  roots: string[],
  qualifying?: PipelineEngine,
  signal?: AbortSignal,
): Promise<LaunchedJob> {
  const workspaceRoots = [...new Set(roots)]
  const pipeline = await requestedPipeline(input, workspaceRoots, qualifying)
  if (pipeline) return launchPipeline(input, workspaceRoots, pipeline, signal)

  const preview = input.sandbox && !input.retry
    ? await preparePreview(input, workspaceRoots)
    : undefined

  try {
    signal?.throwIfAborted()
    const proc = await spawnJob({
      prepared: preview?.prepared,
      command: boundCommand(input),
      cwd: input.cwd,
      environment: input.environment,
      cols: input.cols ?? 80,
      rows: input.rows ?? 24,
      shell: input.shell,
    })
    const sandbox = preview && {
      ...preview,
      tags: preview.tag ? [preview.tag] : [],
    }
    return { proc, sandbox }
  } catch (error) {
    await preview?.cleanup()
    throw error
  }
}
