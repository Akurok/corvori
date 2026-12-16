import { getCommand } from '@cv/core/approval-presentation'
import { MAX_APPROVAL_PATTERNS } from '@cv/core/limits'
import { sha256 } from '@cv/core/sha256'
import { coveringShellPrefixes, literalShellStages } from '@cv/core/shell/direct-command'
import { shellRetry, type ShellRetryStage } from '@cv/core/shell/retry'
import type { ToolApprovals } from '@cv/core/types/tools'

import { analyzeShellCommand } from './approval'

/** Server-resolved shell information attached to a checked retry request. */
export type ShellRetryReview = {
  shell: string
  qualified?: true
  exactKey: string
  stage?: ShellRetryStage
}

export function exactShellKey(command: string, shell: string) {
  return sha256(JSON.stringify([shell, command]))
}

type RetryGrant =
  | { list: 'shell'; additions: string[]; patterns: string[] }
  | { list: 'shellExact'; additions: string[]; command: string }

/** Describes the complete grant, provided it can fit in the chat's approval memory. */
export function retrySessionGrant(
  input: unknown,
  review: ShellRetryReview | undefined,
  approvals: ToolApprovals | undefined,
  mode: string | null | undefined,
): RetryGrant | undefined {
  if (!review?.shell || !shellRetry(input) || mode === 'plan') return
  if (approvals?.mode === 'unrestricted') return
  const original = getCommand(input)
  if (!original?.trim()) return
  const command = review.stage ? stageCommand(original, review) : original
  if (!command) return

  const { patterns, unsafe } = analyzeShellCommand(command, [])
  const covered = !unsafe && coveringShellPrefixes(
    command,
    patterns,
    review.shell,
    review.qualified,
  )
  if (covered && covered.size === patterns.length) {
    const additions = grantAdditions(patterns, approvals?.shell)
    if (additions) return { list: 'shell', additions, patterns }
    return
  }

  // An exact grant applies to a whole launch, so it cannot represent one stage.
  if (review.stage) return
  const additions = grantAdditions([review.exactKey], approvals?.shellExact)
  if (additions) return { list: 'shellExact', additions, command }
}

function stageCommand(original: string, { shell, stage }: ShellRetryReview) {
  if (!stage) return
  const plan = literalShellStages(original, [], shell)
  if (plan?.operator !== stage.operator) return
  const command = plan.stages[stage.index]?.command
  return command === stage.command ? command : undefined
}

function grantAdditions(values: string[], existing: string[] = []) {
  const saved = new Set(existing)
  const additions = values.filter(value => !saved.has(value))
  const fits = existing.length + additions.length <= MAX_APPROVAL_PATTERNS
  if (!additions.length || fits) {
    return additions
  }
}
