import { formatDuration } from '@/lib/utils'
import type { ReasoningPart } from '@cv/convex/model/chat/types'
import { getDescription } from '@cv/core/approval-presentation'
import * as ToolNames from '@cv/core/tool-names'
import type { ShellToolOutput } from '@cv/core/types/tools'
import type { ToolUIPart } from 'ai'
import { isReasoningUIPart } from './ui-parts'

import { getToolStatus, type PartGroup } from './parts'
import type { SegmentGroups } from './rows'
import { parseOutputValue } from './tool-output'
import type { WorkDescription } from './work-description'
import { toolsInGroup, type WorkGroup } from './work-layout'

/** Summarizes the loaded activity; file categories count distinct paths. */
export function summarizeWork(
  messageId: string,
  work: WorkGroup,
  slices: SegmentGroups[],
  toolErrors?: string[],
) {
  return summarizeWorkSources([{ messageId, work, slices, toolErrors }])
}

type WorkSource = {
  messageId: string
  work: WorkGroup
  slices: SegmentGroups[]
  toolErrors?: string[]
}

function sourceGroups({ work, slices }: WorkSource) {
  return work.groups.flatMap(({ segmentIndex, groupIndex }) => {
    const group = slices.find((slice) => slice.segmentIndex === segmentIndex)
      ?.groups[groupIndex]
    return group ? [{ group, segmentIndex }] : []
  })
}

/** Combines file paths and jobs across messages while keeping tool IDs local. */
export function summarizeWorkSources(sources: WorkSource[]) {
  const reports = new Set(
    sources.flatMap(
      ({ work }) => work.reports?.map((report) => report.jobId) ?? [],
    ),
  )
  const matchedJobs = new Set<string>()
  const tools: ToolUIPart[] = []
  const groups: PartGroup[] = []
  const descriptions: WorkDescription[] = []
  let running = false
  for (const source of sources) {
    const localGroups = sourceGroups(source)
    groups.push(...localGroups.map(({ group }) => group))
    const calls = new Map(
      localGroups.flatMap(({ group, segmentIndex }) =>
        toolsInGroup(group).map((part) =>
          [
            part.toolCallId,
            { part, segmentIndex },
          ] as const
        )
      ),
    )
    for (const { part, segmentIndex } of calls.values()) {
      tools.push(part)
      const description = toolDescription(part, source.messageId, segmentIndex)
      if (description) descriptions.push(description)
      const jobId = shellJobId(part)
      if (jobId && reports.has(jobId)) matchedJobs.add(jobId)
      else if (!source.toolErrors?.includes(part.toolCallId)) {
        const status = getToolStatus(part)
        running ||= status === 'running' || status === 'pending'
      }
    }
  }
  running ||= groups.some(isThinking)
  const preferred = descriptions.filter(({ kind }) => kind === 'exec').at(-1)
    ?? descriptions.at(-1)
  const activity = fallbackLabel(tools, groups, reports.size - matchedJobs.size)
  return { label: preferred?.text ?? activity, activity, running, descriptions }
}

function toolDescription(
  part: ToolUIPart,
  messageId: string,
  segmentIndex: number,
): WorkDescription | undefined {
  if (part.state === 'input-streaming') return
  const kind = part.type === ToolNames.EXEC_TOOL_PART_TYPE
    ? 'exec'
    : part.type === ToolNames.SHELL_TOOL_PART_TYPE
    ? 'shell'
    : undefined
  if (!kind) return
  const text = getDescription(parseOutputValue(part.input))
  if (!text) return
  return {
    id: JSON.stringify([messageId, part.toolCallId]),
    messageId,
    segmentIndex,
    kind,
    text,
  }
}

function fallbackLabel(
  tools: ToolUIPart[],
  groups: PartGroup[],
  reportCommands: number,
) {
  const activity = tools.length || reportCommands
    ? activityLabel(tools, reportCommands)
    : ''
  const label = [activity, thinkingLabel(groups)].filter(Boolean).join(', ')
    || 'Tool activity'

  return label[0].toUpperCase() + label.slice(1)
}

/** Adds the recorded duration of every thinking block in the work group. */
function thinkingLabel(groups: PartGroup[]): string {
  const parts = groups.flatMap((group) =>
    group.type === 'single' && isReasoningUIPart(group.part)
      ? [group.part as ReasoningPart]
      : []
  )
  if (!parts.length) return ''
  if (parts.some((part) => part.state === 'streaming')) return 'thinking…'
  const duration = parts.reduce(
    (total, part) => total + Math.max(0, part.duration ?? 0),
    0,
  )
  return duration > 0 ? `thought for ${formatDuration(duration)}` : 'thought'
}

function isThinking(group: PartGroup): boolean {
  return (
    group.type === 'single'
    && isReasoningUIPart(group.part)
    && group.part.state === 'streaming'
  )
}

function shellJobId(part: ToolUIPart): string | undefined {
  if (part.type !== ToolNames.SHELL_TOOL_PART_TYPE) return
  return parseOutputValue<ShellToolOutput>(part.output)?.jobId
}

function activityLabel(tools: ToolUIPart[], reportCommands: number): string {
  const reads = new Set<string>()
  const changes = new Set<string>()
  let attachmentCalls = 0
  let commands = reportCommands
  let listedSkills = false
  let other = 0

  for (const part of tools) {
    const path = toolPath(part)
    if (part.type === ToolNames.READ_FILE_TOOL_PART_TYPE && path) {
      reads.add(path)
    } else if (part.type === ToolNames.READ_ATTACHMENT_TOOL_PART_TYPE) {
      attachmentCalls++
    } else if (
      (part.type === ToolNames.WRITE_FILE_TOOL_PART_TYPE
        || part.type === ToolNames.EDIT_FILE_TOOL_PART_TYPE)
      && path
    ) {
      changes.add(path)
    } else if (part.type === ToolNames.SHELL_TOOL_PART_TYPE) {
      commands++
    } else if (part.type === ToolNames.LIST_SKILLS_TOOL_PART_TYPE) {
      listedSkills = true
    } else if (part.type !== ToolNames.SHELL_OUTPUT_TOOL_PART_TYPE) {
      other++
    }
  }

  return (
    [
      countLabel(reads.size, 'Read', 'file'),
      attachmentCalls === 1 ? 'read attachment' : '',
      attachmentCalls > 1 ? `read attachment ×${attachmentCalls}` : '',
      countLabel(changes.size, 'edited', 'file'),
      countLabel(commands, 'ran', 'command'),
      listedSkills ? 'listed skills' : '',
      other ? `${other} other tool ${other === 1 ? 'call' : 'calls'}` : '',
    ]
      .filter(Boolean)
      .join(', ') || 'Tool activity'
  )
}

function countLabel(count: number, verb: string, noun: string): string {
  return count ? `${verb} ${count} ${noun}${count === 1 ? '' : 's'}` : ''
}

function toolPath(part: ToolUIPart): string | undefined {
  // Input paths stay stable when a result adds a canonical absolute path
  const input = parseOutputValue<{ path?: unknown }>(part.input)
  const output = parseOutputValue<{ path?: unknown }>(part.output)
  const path = input?.path ?? output?.path
  return typeof path === 'string' && path.trim() ? path : undefined
}
