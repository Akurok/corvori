import { hasShellPrefixGrant } from '@cv/core/shell/direct-command'
import type { PipelineEngine } from '@cv/core/shell/job-protocol'
import type { ShellRetryStage } from '@cv/core/shell/retry'

import { type TaggedShellDenial, uniqueShellDenials } from './sandbox/denials'

export type StagePlan = {
  shell: string
  operator: ShellRetryStage['operator']
  stages: { host: boolean; command: string }[]
  start: number
  engine?: PipelineEngine
}

export type StageResults = {
  plan: StagePlan
  exits: Map<number, number | null>
  closedPipes: Set<number>
  tags: Map<number, string>
  denials: TaggedShellDenial[]
}

export type ScopedShellRetry = { plan: StagePlan; stage: ShellRetryStage }

export function failedSandboxStages({ plan, exits, closedPipes }: StageResults) {
  const failed: ShellRetryStage[] = []
  for (const [index, exitCode] of exits) {
    if (exitCode === null || exitCode === 0 || plan.stages[index]!.host) continue
    // POSIX shells can report a SIGPIPE from a short-reading consumer as 141.
    if (plan.operator === '|' && (closedPipes.has(index) || exitCode === 141)) continue
    const { command } = plan.stages[index]!
    failed.push({ index, command, exitCode, operator: plan.operator })
  }
  return failed
}

export function selectStageRetry(
  { plan, tags, denials }: StageResults,
  failed: ShellRetryStage[],
) {
  const deniedTags = new Set(denials.map(event => event.tag))
  const denied = failed.filter(({ index }) => deniedTags.has(tags.get(index) ?? ''))
  const candidates = denied.length ? denied : failed
  const stage = candidates.length === 1 ? candidates[0] : undefined
  const relevant = stage
    ? denials.filter(event => event.tag === tags.get(stage.index))
    : denials
  return {
    scoped: stage && { stage, plan },
    denials: uniqueShellDenials(relevant),
  }
}

/** Recheck saved host grants. A one-time retry does not carry over to another replay. */
export function replayStagePlan(
  { plan, stage }: ScopedShellRetry,
  grants?: string[],
): StagePlan {
  return {
    ...plan,
    start: plan.operator === '&&' ? stage.index : 0,
    stages: plan.stages.map(({ command, host }, index) => ({
      command,
      host: index === stage.index
        || (host && hasShellPrefixGrant(command, grants, plan.shell, !!plan.engine)),
    })),
  }
}
