import type { FolderWorkspace } from '@cv/core/types/workspace'
import { workspaceKey } from '@cv/core/workspace/transition'

/** The resolved target of a one-time sensitive-file approval. */
export type ShellPathReview = {
  cwd: string
  shell: string
  workspace: string
  sensitivePaths: string[]
}

export function projectKey(workspace?: FolderWorkspace) {
  return workspaceKey(
    workspace?.sessionOnly || workspace?.agentOnly ? undefined : workspace,
  )
}
