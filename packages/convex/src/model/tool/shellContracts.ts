import type { ShellAnsiState, ShellOutputSpan } from '@cv/core/types/tools'
import type { FolderWorkspace } from '@cv/core/types/workspace'

import { type ShellStreamEvent } from '../sidecar'

export type ShellJobContext = {
  allowedPaths?: string[]
  sessionId: string
  /** Session that owns this job's lifecycle. */
  owner?: string
  workspaceId: string
  workspace?: FolderWorkspace
  shell?: string
  allowInteractiveShells?: boolean
  allowSandboxNetworkAccess?: boolean
  /** Tool call the job's terminal belongs to. */
  messageId?: string
  messageCreatedAt?: number
  toolCallId?: string
}

export type ShellJobInput = {
  escalate?: true
  /** @deprecated Only for previously recorded calls, excluded from new tool input. */
  sandbox?: boolean
  cwd?: string
  cmd: string
  /** Summary of the command, including the reason for any host request. */
  desc?: string
  wait?: number
}

export type ShellOutputInput = {
  jobId: string
  wait?: number
  offset?: number
}

export type ShellReadPosition = {
  offset: number
  ansiState: ShellAnsiState
  covered: ShellOutputSpan[]
}

export type PostSidecar = <T>(path: string, body: unknown) => Promise<T>

export type OpenStream = (
  path: string,
  query: Record<string, string>,
  signal?: AbortSignal,
) => AsyncGenerator<ShellStreamEvent>

export type ShellJobOptions = {
  readOnlyWorkspace?: true
  sandbox?: true
  mixedPipelinePrefixes?: string[]
  trackShellStages?: true
  sensitivePaths?: string[]
  hostReview?: string
  abortSignal?: AbortSignal
  bindSessionDir?: true
  scopedPaths?: { alias: string; target: string }[]
  /**
   * Stops watching a job at this timestamp, yielding one last `running` output.
   * Lets a caller hand the job to another watcher before it runs out of time.
   */
  windowDeadline?: number
  /** Injectable for tests. */
  post?: PostSidecar
  openStream?: OpenStream
  pollIntervalMs?: number
  heartbeatMs?: number
  readPosition?: ShellReadPosition
  onStarted?: (jobId: string) => Promise<number | null | undefined>
}

/** Picks up a job another watcher left running, continuing its scrollback. */
export type ShellJobResume = {
  jobId: string
  jobNumber?: number
  term: string
  termOffset: number
}
