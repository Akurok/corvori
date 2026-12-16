import { hasShellPrefixGrant, literalShellStages, mixedShellStages, supportsMixedPipelineShell } from '@cv/core/shell/direct-command'

import type { PipelineEngine } from '@cv/core/shell/job-protocol'
import { realpath } from 'node:fs/promises'
import type { StartShellJobInput } from './job-protocol'
import { prepareShellLaunch, type ShellLaunch } from './launch'
import { pipelineEngine, qualifiedEngines } from './pipeline-engines'
import { spawnPipeline, spawnSequence } from './pipeline-process'
import { BOUNDARY_FAILURE, powerShellPipeline } from './powershell/pipeline'
import { type ShellJobProcess, spawnJob } from './pty'
import { windowsDockerFallback } from './sandbox/docker-preview'
import { preparePreview, type SandboxPreview } from './sandbox/preview'
import { replayStagePlan, type ScopedShellRetry, type StagePlan, type StageResults } from './stage-retry'
import { shellPath, withBoundSessionDir } from './system-shell'

type JobSandbox = Pick<SandboxPreview, 'backend' | 'cleanup' | 'publish'> & {
  tags: string[]
  canRetry?: () => boolean
  stageResults?: StageResults
}

type LaunchedJob = {
  proc: ShellJobProcess
  sandbox?: JobSandbox
}

type SplitShellPlan = {
  stages: { host: boolean; command: string }[]
  shell: string
  operator?: '|' | '&&'
  boundaryFailure?: number
  tracked?: StagePlan
}

type LaunchOptions = {
  qualifying?: PipelineEngine
  signal?: AbortSignal
  trackStage?: (pid: number) => Promise<void>
  retryStage?: ScopedShellRetry
}

async function requestedSplit(
  input: StartShellJobInput,
  roots: string[],
  qualifying?: PipelineEngine,
): Promise<SplitShellPlan | undefined> {
  if (
    !input.sandbox || (!input.trackShellStages && !input.mixedPipelinePrefixes?.length)
  ) {
    return
  }
  if (input.readOnlyWorkspace || input.retry || input.allowInteractiveShells) {
    return
  }
  if (windowsDockerFallback()) {
    return
  }

  const selected = input.shell || shellPath()
  const grants = input.mixedPipelinePrefixes ?? []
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

  if (input.trackShellStages && process.platform !== 'win32') {
    const literal = literalShellStages(input.command, grants, shell)
    if (!literal || literal.stages.every(stage => stage.host)) return
    const tracked = { ...literal, shell, start: 0, engine }
    return { ...tracked, tracked }
  }

  const plan = mixedShellStages(input.command, grants, shell)

  return plan && { shell, stages: plan.stages, operator: plan.operator }
}

function boundCommand(input: StartShellJobInput) {
  return input.boundSessionDir
    ? withBoundSessionDir(input.command, input.boundSessionDir)
    : input.command
}

async function launchSplit(
  input: StartShellJobInput,
  roots: string[],
  plan: SplitShellPlan,
  { signal, trackStage }: LaunchOptions,
): Promise<LaunchedJob> {
  const previews: SandboxPreview[] = []
  const tags: string[] = []
  const start = plan.tracked?.start ?? 0
  const stageResults: StageResults | undefined = plan.tracked && {
    plan: plan.tracked,
    exits: new Map(),
    closedPipes: new Set(),
    tags: new Map(),
    denials: [],
  }
  const cleanup = async () => {
    const results = await Promise.allSettled(
      previews.map((job) => job.cleanup()),
    )
    if (results.some((result) => result.status === 'rejected')) {
      console.error('Failed to clean up a shell sandbox stage')
    }
  }

  const stages = plan.stages.slice(start)
  const prepare = stages.map((stage, relativeIndex) => async () => {
    const index = start + relativeIndex
    if (plan.operator === '&&' && index > 0) {
      const cwd = await realpath(input.cwd)
      if (cwd !== input.cwd) {
        throw new Error('Shell working directory changed during the command chain')
      }
    }

    const current = { ...input, shell: plan.shell, command: stage.command }
    // The preview maps named POSIX shells to their system paths.
    const sandboxInput = plan.tracked && !plan.tracked.engine
      ? { ...current, shell: input.shell }
      : current
    const preview = stage.host ? undefined : await preparePreview(sandboxInput, roots)
    if (preview) {
      previews.push(preview)
      if (preview.tag) {
        tags.push(preview.tag)
        stageResults?.tags.set(index, preview.tag)
      }
    }
    return prepareShellLaunch({
      ...current,
      command: boundCommand(current),
      prepared: preview?.prepared,
    })
  })

  try {
    if (plan.operator === '&&') {
      let failedInSandbox = false
      const proc = await spawnSequence(prepare, {
        signal,
        trackStage,
        onStageExit: (index, code) => {
          const position = index + start
          stageResults?.exits.set(position, code)
          failedInSandbox = code !== null && code !== 0 && !plan.stages[position]!.host
        },
      })
      const sandbox = stages.some(stage => !stage.host)
        ? { tags, cleanup, stageResults, canRetry: () => failedInSandbox }
        : undefined
      return { proc, sandbox }
    }

    // Prepare all pipe stages before any stage executes.
    const launches: ShellLaunch[] = []
    for (const stage of prepare) {
      signal?.throwIfAborted()
      launches.push(await stage())
    }
    signal?.throwIfAborted()
    const proc = await spawnPipeline(launches, plan.boundaryFailure, stageResults && {
      onStageExit: (index, code) => stageResults.exits.set(index, code),
      onPipeClosed: (index) => stageResults.closedPipes.add(index),
    })
    const sandbox = previews.length ? { tags, cleanup, stageResults } : undefined
    return { proc, sandbox }
  } catch (error) {
    await cleanup()
    throw error
  }
}

export async function launchShellJob(
  input: StartShellJobInput,
  roots: string[],
  options: LaunchOptions = {},
): Promise<LaunchedJob> {
  const workspaceRoots = [...new Set(roots)]
  if (options.retryStage) {
    const tracked = replayStagePlan(options.retryStage, input.mixedPipelinePrefixes)
    if (tracked.engine) {
      const current = await pipelineEngine(tracked.shell, [
        ...workspaceRoots,
        ...(input.grantedPaths ?? []),
      ])
      if (current !== tracked.engine) {
        throw new Error('The original pipeline shell has changed')
      }
    }
    return launchSplit(input, workspaceRoots, { ...tracked, tracked }, options)
  }
  const plan = await requestedSplit(input, workspaceRoots, options.qualifying)
  if (plan) return launchSplit(input, workspaceRoots, plan, options)

  const preview = input.sandbox && !input.retry
    ? await preparePreview(input, workspaceRoots)
    : undefined

  try {
    options.signal?.throwIfAborted()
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
