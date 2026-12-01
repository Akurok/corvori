import {
  SHELL_OUTPUT_TOOL_PART_TYPE,
  SHELL_TOOL_PART_TYPE,
} from '@cv/core/const'
import type { ShellJobSummary, ShellToolOutput } from '@cv/core/types/tools'
import type { ToolUIPart, UIMessage } from 'ai'

import { type ShellReportPart, isShellReportPart } from './parts'
import { type MessageRow, segmentGroupsFor } from './rows'
import { findShellJob } from './shell-jobs-store'
import { reportBlockKey, toolBlockKey } from './tool-expansion'
import { parseOutputValue } from './tool-output'
import type { MessageRecord } from './types'
import { toolsInGroup } from './work-layout'

type GroupRow = Extract<MessageRow, { kind: 'group' }>

export type ShellRowSource = {
  jobs: ShellJobSummary[]
  getMessage: (id: string) => UIMessage | null
  getMetadata: (id: string) => MessageRecord | undefined
}

function partGroup(row: GroupRow, source: ShellRowSource) {
  const message = source.getMessage(row.messageId)
  if (!message) return
  const slices = segmentGroupsFor(message, source.getMetadata(row.messageId))
  return slices.find((slice) => slice.segmentIndex === row.segmentIndex)
    ?.groups[row.groupIndex]
}

export function isWaitingForegroundShell(job: ShellJobSummary) {
  return job.waiting && job.status === 'running' && !job.background
}

function waitingJob(part: ToolUIPart, jobs: ShellJobSummary[]) {
  if (part.type !== SHELL_TOOL_PART_TYPE || !jobs.length) return
  const output = parseOutputValue<ShellToolOutput>(part.output)
  // Settled historical calls can share their toolCallId with a later job.
  const settled =
    part.state === 'output-available' &&
    output?.status !== 'running' &&
    output?.status !== 'background'
  if (settled) return
  const input = parseOutputValue<{ jobId?: string }>(part.input)
  const job = findShellJob(jobs, output?.jobId ?? input?.jobId, part.toolCallId)
  if (job && isWaitingForegroundShell(job)) return job
}

type WaitingShell = {
  jobId: string
  messageId: string
  toolCallId: string
  workId?: string
}

/** Resolves live prompts against the complete transcript before projecting visible rows. */
export function waitingShellsByRow(rows: MessageRow[], source: ShellRowSource) {
  const waiting = new Map<string, WaitingShell[]>()
  if (!source.jobs.some(isWaitingForegroundShell)) return waiting
  for (const row of rows) {
    if (row.kind !== 'group') continue
    const group = partGroup(row, source)
    if (!group) continue
    const shells: WaitingShell[] = []
    for (const part of toolsInGroup(group)) {
      const job = waitingJob(part, source.jobs)
      if (job)
        shells.push({
          jobId: job.jobId,
          messageId: row.messageId,
          toolCallId: part.toolCallId,
          workId: row.workId,
        })
    }
    if (shells.length) waiting.set(row.key, shells)
  }
  return waiting
}

/** Includes virtualized commands and reports folded in from later messages. */
export function collapsibleShellKeys(
  workId: string,
  rows: MessageRow[],
  source: ShellRowSource,
) {
  const keys: string[] = []
  for (const row of rows) {
    if (row.kind !== 'group' || row.workId !== workId) continue
    const group = partGroup(row, source)
    if (!group) continue
    if (group.type === 'single' && isShellReportPart(group.part)) {
      keys.push(
        reportBlockKey(row.messageId, (group.part as ShellReportPart).jobId),
      )
      continue
    }
    for (const part of toolsInGroup(group)) {
      const shell =
        part.type === SHELL_TOOL_PART_TYPE ||
        part.type === SHELL_OUTPUT_TOOL_PART_TYPE
      if (shell && !waitingJob(part, source.jobs)) {
        keys.push(toolBlockKey(row.messageId, part.toolCallId))
      }
    }
  }
  return keys
}
