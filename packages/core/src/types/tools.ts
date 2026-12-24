import type * as V from '@cv/convex/validators'
import type { Infer } from 'convex/values'

import type { ShellDiagnostics } from '../shell/diagnostics'
import type { ShellJobSummary as SidecarShellJobSummary } from '../shell/job-protocol'

export type RememberScope = Infer<typeof V.rememberScopeValidator>

export type ToolApprovals = Infer<typeof V.toolApprovalsValidator>

export type ApproveToolArgs<SessionId extends string = string> = {
  sessionId: SessionId
  childSessionId?: SessionId
  toolCallId: string
  approvalId?: string
  approved: boolean
  reason?: string
  remember?: RememberScope
  /** Note from the user, delivered to the agent alongside the response. */
  note?: string
}

/** Includes `timeout` for shell output saved before process limits were removed. */
export type ShellJobStatus =
  | 'running'
  | 'done'
  | 'killed'
  | 'timeout'
  | 'background'
  | 'lost'

/** A watched background job's outcome, delivered as a chat message part. */
export type ShellReportPart = {
  type: 'shell-report'
  jobId: string
  jobNumber?: number
  command: string
  status: Exclude<ShellJobStatus, 'running' | 'background'> | 'failed'
  exitCode?: number
  text: string
}

export type ShellToolOutput = ShellDiagnostics & {
  sandboxed?: true
  jobId: string
  /** Public handle within the shared chat. */
  jobNumber?: number
  /** Absolute deadline used to resume an in-flight wait in a new action. */
  waitUntil?: number
  status: ShellJobStatus
  exitCode: number | null
  /** Plain text output; one page when range is present. Empty on preliminary updates. */
  text: string
  /** Raw output tail. May contain ANSI escapes. */
  term: string
  /** Index of term[0] in the job's full decoded output. */
  termOffset: number
  /**
   * True when the sidecar reports that the terminal is waiting for input.
   * Only meaningful while the job is running.
   */
  waiting?: boolean
  /** Bounded output delivered by a shell call or completion report. */
  range?: ShellOutputRange
}

export type ShellAnsiState = 'text' | 'escape' | 'charset' | 'csi' | 'osc' | 'oscEscape'

export type ShellOutputSpan = { start: number; end: number }

export type ShellOutputRange = {
  requestedOffset: number
  startOffset: number
  nextOffset: number
  bufferEnd: number
  hasMore: boolean
  replay: boolean
  unavailable: ShellOutputSpan[]
  /** Earlier unread output skipped to report recent progress. */
  skipped?: ShellOutputSpan
  ansiState: ShellAnsiState
}

export type ShellModelToolOutput = {
  type: 'text'
  value: string
}

/** Where a job's terminal is rendered. */
export type ShellJobRef = {
  messageId?: string
  /** Anchors a jump to a message the client has not loaded yet. */
  messageCreatedAt?: number
  toolCallId?: string
}

/** Summary of a sidecar job, surfaced to the user for live monitoring/control. */
export type ShellJobSummary = Omit<SidecarShellJobSummary, 'status'> & {
  status: ShellJobStatus
}

/** Incremental output read from a running sidecar shell job. */
export type ShellJobPoll = {
  chunk: string
  nextOffset: number
  bufferStart: number
  status: ShellJobStatus
  exitCode: number | null
  background: boolean
  waiting: boolean
}
