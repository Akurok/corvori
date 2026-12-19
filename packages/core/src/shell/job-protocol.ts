import type { ShellRetry, ShellRetryDetails } from './retry'

export type PipelineEngine = {
  name: string
  path: string
  version: string
  nativeBytePipes?: boolean
}

export const MIXED_PIPELINE_VERSION = 1
export const STAGE_RETRY_VERSION = 1

export type SandboxLaunchCheck =
  | { ready: true }
  | { ready: false; scopeError?: string }

export type PtyMode = 'pty' | 'script' | 'pipe'

export type ShellJobStatus = 'running' | 'done' | 'killed'

export type StartShellJobInput = {
  agentId?: string
  homeId?: string
  sessionId: string
  /** Whoever's stop terminates this job. */
  owner?: string
  /** Message (tool call) this job belongs to. */
  messageId?: string
  messageCreatedAt?: number
  toolCallId?: string
  workspaceId: string
  revision?: number
  authority?: string
  grantedPaths?: string[]
  projectRoots?: string[]
  readOnlyWorkspace?: true
  sandbox?: true
  allowSandboxNetworkAccess?: true
  mixedPipelinePrefixes?: string[]
  trackShellStages?: true
  retry?: ShellRetry
  /** An explicit one-time directory grant that may follow this job's retry. */
  oneTimeCwd?: string
  command: string
  cwd: string
  environment?: {
    AGENT_DIR?: string
    WORKSPACE_DIR?: string
    SESSION_DIR?: string
  }
  boundSessionDir?: string
  background?: boolean
  cols?: number
  rows?: number
  shell?: string
  allowInteractiveShells?: boolean
}

export type ShellJobSummary = {
  retryOf?: string
  agentId?: string
  homeId?: string
  jobId: string
  messageId?: string
  messageCreatedAt?: number
  toolCallId?: string
  command: string
  status: ShellJobStatus
  exitCode: number | null
  background: boolean
  waiting: boolean
  allowInteractiveShells?: boolean
  startedAt: number
  exitedAt?: number
  mode: PtyMode
}

export type PollResult = ShellRetryDetails & {
  sandboxed?: true
  retryShell?: { path: string; interactive?: true }
  chunk: string
  nextOffset: number
  bufferStart: number
  status: ShellJobStatus
  exitCode: number | null
  background: boolean
  waiting: boolean
  bufferEnd: number
  /** Present when the request includes `tailChars`. */
  term?: string
  termOffset?: number
}

export type ShellOutputSnapshot = PollResult & {
  term: string
  termOffset: number
}

export type ShellStreamEvent =
  | { type: 'chunk'; text: string; nextOffset: number }
  | { type: 'meta'; background: boolean; waiting: boolean }
  | (
    & { type: 'end'; status: ShellJobStatus; exitCode: number | null }
    & ShellRetryDetails
  )
