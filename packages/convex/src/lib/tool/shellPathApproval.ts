import { hasShellPrefixGrant, isLiteralShellCommand, literalShellStages } from '@cv/core/shell/direct-command'
import { scopedShellOperands } from '@cv/core/shell/scoped-operands'
import type { FolderWorkspace } from '@cv/core/types/workspace'
import { workspaceKey } from '@cv/core/workspace/transition'

import { analyzeShellCommand, commandReferencesForbiddenPath } from './approval'

/** The directory checked at launch and optional host prefixes offered for this call. */
export type ShellPathReview = {
  cwd: string
  shell: string
  workspace: string
  prefixes: string[]
}

export type ShellPathAccess = ShellPathReview & { once: boolean }

export function projectKey(workspace?: FolderWorkspace) {
  return workspaceKey(
    workspace?.sessionOnly || workspace?.agentOnly ? undefined : workspace,
  )
}

/** Only suggest grants that the literal launch planner can apply independently. */
export function shellPathPrefixes(
  command: string,
  shell: string,
  existing: string[] = [],
  qualified = false,
) {
  if (
    commandReferencesForbiddenPath(command) || scopedShellOperands(command, shell).length
  ) {
    return []
  }
  const plan = literalShellStages(command, existing, shell)
  if (!plan && !isLiteralShellCommand(command, shell)) return []

  const { unsafe, unapproved } = analyzeShellCommand(command, existing)
  if (unsafe) return []
  const stages = plan?.stages ?? [{ command }]
  return unapproved.filter(prefix =>
    stages.some(stage => hasShellPrefixGrant(stage.command, [prefix], shell, qualified))
  )
}
