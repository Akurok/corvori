import type { FolderWorkspace } from '@cv/core/types/workspace'
import { workspaceKey } from '@cv/core/workspace/transition'

/** The directory checked at launch and optional host prefixes offered for this call. */
export type ShellPathReview = {
  cwd: string
  shell: string
  workspace: string
  prefixes: string[]
  sensitivePaths?: string[]
}

export type ShellPathAccess = ShellPathReview & { once: boolean }

export function projectKey(workspace?: FolderWorkspace) {
  return workspaceKey(
    workspace?.sessionOnly || workspace?.agentOnly ? undefined : workspace,
  )
}
