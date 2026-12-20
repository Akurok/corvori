import type { ShellFailedStage } from '@cv/core/shell/diagnostics'
import type { PipelineEngine } from '@cv/core/shell/job-protocol'

export type StagePlan = {
  operator: ShellFailedStage['operator']
  stages: { host: boolean; command: string }[]
  engine?: PipelineEngine
}

export type StageResults = {
  plan: StagePlan
  exits: Map<number, number | null>
  closedPipes: Set<number>
  tags: Map<number, string>
}

export function failedSandboxStages({ plan, exits, closedPipes }: StageResults) {
  const failed: ShellFailedStage[] = []
  for (const [index, exitCode] of exits) {
    if (exitCode === null || exitCode === 0 || plan.stages[index]!.host) continue
    // POSIX shells can report a SIGPIPE from a short-reading consumer as 141.
    if (plan.operator === '|' && (closedPipes.has(index) || exitCode === 141)) continue
    const { command } = plan.stages[index]!
    failed.push({ index, command, exitCode, operator: plan.operator })
  }
  return failed
}
