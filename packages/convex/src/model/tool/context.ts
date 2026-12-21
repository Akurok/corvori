import type { ShellToolOutput, ToolApprovals } from '@cv/core/types/tools'
import type { FolderWorkspace } from '@cv/core/types/workspace'

import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import type { ShellHostReview } from '../../lib/tool/shellHostApproval'
import type { ShellPathReview } from '../../lib/tool/shellPathApproval'
import type { ExecutionApprovals, FilesystemCall } from './executionApprovals'
import type { ShellReadPosition } from './shellContracts'
import type { workspaceSandbox } from './shellLaunchPolicy'
import type { ShellSandboxPolicy } from './shellPolicyNote'

export type WorkspaceToolContext = {
  /** The main session (parent's session if sub-agent). */
  sessionId: Id<'sessions'>
  /** Session that owns what this turn spawns. */
  ownerId: Id<'sessions'>
  /** Message the turn is writing into. */
  messageId?: Id<'messages'>
  messageCreatedAt?: number
  workspaceId: string
  workspace?: FolderWorkspace
  /** Shell used to execute commands (system's default when absent). */
  shell?: string
  allowInteractiveShells?: boolean
  allowSandboxNetworkAccess?: boolean
  sandbox?: Awaited<ReturnType<typeof workspaceSandbox>>
  /** Tool approvals, resolved on every call since they update often. */
  approvals?: () => Promise<ToolApprovals | undefined>
  manuallyApproved?: (call: FilesystemCall) => Promise<boolean>
  pathPolicy?: (call?: FilesystemCall) => Promise<ExecutionApprovals>
  claimHostShell?: (call: FilesystemCall, reviewKey: string) => Promise<boolean>
  shellHostReviews?: Map<string, ShellHostReview>
  shellPolicy?: (policy: ShellSandboxPolicy) => void
  shellPathReviews?: Map<string, ShellPathReview>
  pathApprovedCalls?: ReadonlySet<string>
  taskApprovals?: (call?: FilesystemCall) => Promise<ExecutionApprovals>
  isPlanMode?: () => Promise<boolean>
  /** Watches a background job so it can report back. */
  watchJob?: (job: WatchedJobRef) => Promise<void>
  /** Drops the watch once the agent has read or killed the job itself. */
  releaseJob?: (jobId: string) => Promise<void>
  saveShellTerminal?: (output: ShellToolOutput) => Promise<null | void>
  shellWindowDeadline?: number
  bindShell?: (
    jobId: string,
    toolCallId: string,
    command: string,
  ) => Promise<number | null | undefined>
  findShell?: (jobId: string) => Promise<
    {
      jobId: string
      number: number
      command: string
      toolCallId: string
    } | null
  >
  readShellPosition?: (
    jobId: string,
    offset?: number,
  ) => Promise<ShellReadPosition> // prettier-ignore
}

export type WatchedJobRef = {
  jobId: string
  command: string
  toolCallId: string
}

export type PlanToolContext = {
  ctx: ActionCtx
  sessionId: Id<'sessions'>
  execution?: { streamId: Id<'streams'>; generation: number }
  approvals?: () => Promise<ToolApprovals | undefined>
}

export type ToolMeta = {
  name: string
  selectionKey?: string
  label?: string
  description?: string
  category?: string
  requiresAdmin?: boolean
  requiresWorkspace?: boolean
}

export function fileWorkspaceArgs(context: WorkspaceToolContext) {
  return {
    sessionId: context.sessionId,
    workspaceId: context.workspaceId,
    workspace: context.workspace,
  }
}

export function workspaceArgs(context: WorkspaceToolContext) {
  return {
    ...fileWorkspaceArgs(context),
    owner: context.ownerId,
    shell: context.shell,
    allowInteractiveShells: context.allowInteractiveShells ?? false,
  }
}
