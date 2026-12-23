import { getCommand } from '@cv/core/approval-presentation'
import { MAX_APPROVAL_PATTERNS } from '@cv/core/limits'
import { sha256 } from '@cv/core/sha256'
import { requestsHostShell } from '@cv/core/shell/access-request'
import { coveringShellPrefixes } from '@cv/core/shell/direct-command'
import type { ToolApprovals } from '@cv/core/types/tools'

import { analyzeShellCommand } from './approval'

/** Server-resolved shell information attached to a host execution request. */
export type ShellHostReview = {
  shell: string
  qualified?: true
  exactKey: string
  cwd: string
  key: string
  workspace: string
}

export function exactShellKey(command: string, shell: string) {
  return sha256(JSON.stringify([shell, command]))
}

type HostGrant =
  | { list: 'shell'; additions: string[]; patterns: string[] }
  | { list: 'shellExact'; additions: string[]; command: string }

/** Describes the complete grant, provided it can fit in the chat's approval memory. */
export function hostSessionGrant(
  input: unknown,
  review: ShellHostReview | undefined,
  approvals: ToolApprovals | undefined,
  mode: string | null | undefined,
): HostGrant | undefined {
  if (!review?.shell || !requestsHostShell(input) || mode === 'plan') return
  if (approvals?.mode === 'unrestricted') return
  const command = getCommand(input)
  if (!command?.trim()) return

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

  const additions = grantAdditions([review.exactKey], approvals?.shellExact)
  if (additions) return { list: 'shellExact', additions, command }
}

function grantAdditions(values: string[], existing: string[] = []) {
  const saved = new Set(existing)
  const additions = values.filter(value => !saved.has(value))
  const fits = existing.length + additions.length <= MAX_APPROVAL_PATTERNS
  if (!additions.length || fits) {
    return additions
  }
}
