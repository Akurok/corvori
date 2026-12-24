import * as ToolNames from '@cv/core/tool-names'
import type { ShellToolOutput } from '@cv/core/types/tools'
import type { UIMessage } from 'ai'

import type { ShellReportPart } from './parts'
import { isShellReportPart } from './parts'
import type { MessageRow, SegmentGroups, segmentGroupsFor } from './rows'
import { isTranscriptDivider, messageDisplayRole, messageSenderKey } from './sender-groups'
import { parseOutputValue } from './tool-output'
import type { MessageRecord } from './types'
import { toolsInGroup } from './work-layout'

type WorkRow = Extract<MessageRow, { kind: 'work' }>

type GroupRow = Extract<MessageRow, { kind: 'group' }>

type ReportRowsOptions = {
  getMessage: (id: string) => UIMessage | null
  getMetadata: (id: string) => MessageRecord | undefined
  getSegments: typeof segmentGroupsFor
  groupBySender: boolean
}

type ReportRowsState = {
  rows: MessageRow[]
  jobs: Map<string, WorkRow>
  options: ReportRowsOptions
}

/** Records job outcomes on the source work while preserving transcript order. */
export function linkShellReportRows(
  rows: MessageRow[],
  options: ReportRowsOptions,
): MessageRow[] {
  const state: ReportRowsState = { rows: [], jobs: new Map(), options }
  let previousMessageId: string | undefined
  let previousSenderKey: string | null = null

  for (const row of rows) {
    const message = options.getMessage(row.messageId)
    const record = options.getMetadata(row.messageId)
    if (isTranscriptDivider(record)) {
      state.jobs.clear()
      previousMessageId = undefined
      previousSenderKey = null
      state.rows.push(row)
      continue
    }
    if (!message || record?.hidden) {
      state.rows.push(row)
      continue
    }
    if (row.messageId !== previousMessageId) {
      const senderKey = messageSenderKey(message, record, previousSenderKey)
      const sameSender = senderKey !== null && senderKey === previousSenderKey
      if (!options.groupBySender || !sameSender) state.jobs.clear()
      previousMessageId = row.messageId
      previousSenderKey = senderKey
    }
    appendActivityRow(state, row, message, record)
  }

  return state.rows
}

function appendActivityRow(
  state: ReportRowsState,
  row: MessageRow,
  message: UIMessage,
  record: MessageRecord | undefined,
) {
  if (row.kind === 'work') {
    const workRow = { ...row, work: { ...row.work } }
    const slices = state.options.getSegments(message, record)
    registerWorkJobs(workRow, slices, state.jobs)
    state.rows.push(workRow)
    return
  }

  if (row.kind === 'group') {
    const report = reportForRow(row, message, record, state.options.getSegments)
    if (report) {
      const owner = state.jobs.get(report.jobId)
      if (owner) addReport(owner, report.jobId, row.key)
    }
  }
  state.rows.push(row)
}

function registerWorkJobs(
  row: WorkRow,
  slices: SegmentGroups[],
  jobs: Map<string, WorkRow>,
) {
  for (const address of row.work.groups) {
    const group = slices.find(
      (slice) => slice.segmentIndex === address.segmentIndex,
    )?.groups[address.groupIndex]
    if (!group) continue
    for (const part of toolsInGroup(group)) {
      if (part.type !== ToolNames.SHELL_TOOL_PART_TYPE) continue
      const output = parseOutputValue<ShellToolOutput>(part.output)
      if (output?.jobId) jobs.set(output.jobId, row)
    }
  }
}

function reportForRow(
  row: GroupRow,
  message: UIMessage,
  record: MessageRecord | undefined,
  getSegments: ReportRowsOptions['getSegments'],
): ShellReportPart | undefined {
  if (record?.type) return
  if (record?.sender?.type !== 'agent') return
  if (messageDisplayRole(message, record) !== 'assistant') return
  const slices = getSegments(message, record)
  const group = slices.find((slice) => slice.segmentIndex === row.segmentIndex)
    ?.groups[row.groupIndex]
  if (group?.type === 'single' && isShellReportPart(group.part)) {
    return group.part
  }
}

function addReport(row: WorkRow, jobId: string, rowKey: string) {
  row.work.reports = [...(row.work.reports ?? []), { jobId, rowKey }]
}
