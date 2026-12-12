import * as ToolNames from '@cv/core/tool-names'
import { isReasoningUIPart, isToolUIPart, type ToolUIPart, type UIMessage } from 'ai'

import { isRenderablePartGroup, type PartGroup, type ShellReportPart } from './parts'
import { type PresentedPlan, presentedPlanFor } from './presented-plan'
import type { SegmentGroups } from './rows'
import type { MessageRecord } from './types'

export type GroupAddress = { segmentIndex: number; groupIndex: number }

export type ReasoningAddress = GroupAddress & { messageId: string }

export type WorkShellReport = Pick<ShellReportPart, 'jobId' | 'status' | 'exitCode'>

export type WorkGroup = {
  id: string
  groups: GroupAddress[]
  toolCallIds: string[]
  partial: boolean
  reports?: WorkShellReport[]
}

export type LayoutGroup = GroupAddress & {
  group: PartGroup
  workId?: string
  planAfter?: PresentedPlan
}

export type WorkLayout = { groups: LayoutGroup[]; work: WorkGroup[] }

export const ESTIMATED_WORK_ROW_HEIGHT = 36

/** Estimates the space a work detail will take with its tools collapsed. */
export function estimateWorkDetailHeight(group: PartGroup) {
  if (group.type !== 'tools') return ESTIMATED_WORK_ROW_HEIGHT
  return ESTIMATED_WORK_ROW_HEIGHT + group.parts.length * 28
}

export type ResolveWorkId = (
  scope: string,
  activityKeys: string[],
  claimed?: ReadonlySet<string>,
  initialId?: string,
) => string

/** Keeps a run's identity as thinking, tool calls, or older segments arrive. */
export function createWorkIdentity(): ResolveWorkId {
  const ids = new Map<string, string>()
  return (scope, activityKeys, claimed, initialId) => {
    const keys = activityKeys.map((key) => JSON.stringify([scope, key]))
    let id = keys
      .map((key) => ids.get(key))
      .find((id) => id !== undefined && !claimed?.has(id))
      ?? initialId
      ?? keys[0]
    // Prepending older work can give an earlier stretch the later one's ID.
    while (claimed?.has(id)) id = JSON.stringify([id])
    for (const key of keys) ids.set(key, id)
    return id
  }
}

export function toolsInGroup(group: PartGroup): ToolUIPart[] {
  if (group.type === 'tools') return group.parts
  return group.type === 'single' && isToolUIPart(group.part)
    ? [group.part as ToolUIPart]
    : []
}

/** Tool blocks that stay visible outside collapsed work. */
const STANDALONE_TOOL_TYPES: ReadonlySet<string> = new Set([
  ToolNames.ASK_TOOL_PART_TYPE,
  ToolNames.TASK_TOOL_PART_TYPE,
  ToolNames.YIELD_TOOL_PART_TYPE,
])

function isWorkContent(group: PartGroup): boolean {
  if (group.type === 'single' && isReasoningUIPart(group.part)) return true
  const tools = toolsInGroup(group)
  return (
    tools.length > 0
    && tools.every((part) => !STANDALONE_TOOL_TYPES.has(part.type))
  )
}

type PlanLayoutOptions = { draft?: string; toolErrors?: readonly string[] }

/** Groups activity without changing the original segment/group addresses. */
export function buildWorkLayout(
  message: UIMessage,
  record: MessageRecord | undefined,
  slices: SegmentGroups[],
  resolveId: ResolveWorkId = (scope, calls) => JSON.stringify([scope, calls[0]]),
  plans: PlanLayoutOptions = {},
): WorkLayout {
  const all = renderableGroups(slices, plans)

  if (record?.type) return { groups: all, work: [] }
  if (message.role !== 'assistant') {
    // Impersonated messages also show thinking in their sender header, while
    // user tool calls keep their inline presentation
    return {
      groups: all.filter(
        ({ group }) => !(group.type === 'single' && isReasoningUIPart(group.part)),
      ),
      work: [],
    }
  }

  const layout: WorkLayout = { groups: [], work: [] }
  const claimed = new Set<string>()
  const scope = JSON.stringify([message.id, record?.selectedVersion ?? 1])

  for (const { entries, start, end } of activityStretches(all)) {
    if (!isWorkContent(entries[0].group)) {
      layout.groups.push(...entries)
      continue
    }

    const partial = Boolean(
      (start === 0 && record?.hasOlderSegments)
        || (end === all.length && !entries.at(-1)?.planAfter && record?.hasNewerSegments),
    )

    const work = describeWork(entries, scope, partial, claimed, resolveId)

    claimed.add(work.id)
    layout.work.push(work)
    layout.groups.push(
      ...entries.map((entry) => ({ ...entry, workId: work.id })),
    )
  }

  return layout
}

/** Finds the latest loaded thinking, including an empty part that just started. */
export function latestReasoning(
  messageId: string,
  slices: SegmentGroups[],
): ReasoningAddress | undefined {
  for (let s = slices.length - 1; s >= 0; s--) {
    const slice = slices[s]
    for (let g = slice.groups.length - 1; g >= 0; g--) {
      const group = slice.groups[g]
      if (group.type === 'single' && isReasoningUIPart(group.part)) {
        return { messageId, segmentIndex: slice.segmentIndex, groupIndex: g }
      }
    }
  }
}

function renderableGroups(
  slices: SegmentGroups[],
  { draft, toolErrors }: PlanLayoutOptions,
): LayoutGroup[] {
  return slices.flatMap((slice) =>
    slice.groups.flatMap((group, groupIndex) => {
      if (!isRenderablePartGroup(group)) return []
      const planAfter = group.type === 'single'
        ? presentedPlanFor(group.part, draft, toolErrors)
        : undefined
      return [{ group, groupIndex, segmentIndex: slice.segmentIndex, planAfter }]
    })
  )
}

function activityStretches(groups: LayoutGroup[]) {
  const stretches: { entries: LayoutGroup[]; start: number; end: number }[] = []
  let start = 0
  while (start < groups.length) {
    let end = start + 1
    if (isWorkContent(groups[start].group)) {
      while (end < groups.length) {
        if (groups[end - 1].planAfter || !isWorkContent(groups[end].group)) break
        end++
      }
    }
    stretches.push({ entries: groups.slice(start, end), start, end })
    start = end
  }
  return stretches
}

function describeWork(
  entries: LayoutGroup[],
  scope: string,
  partial: boolean,
  claimed: ReadonlySet<string>,
  resolveId: ResolveWorkId,
): WorkGroup {
  const toolCallIds = entries.flatMap(({ group }) =>
    toolsInGroup(group).map((part) => part.toolCallId)
  )
  const thinkingKeys = entries.flatMap(({ group, segmentIndex, groupIndex }) =>
    group.type === 'single' && isReasoningUIPart(group.part)
      ? [`thinking:${segmentIndex}:${groupIndex}`]
      : []
  )
  return {
    id: resolveId(scope, [...toolCallIds, ...thinkingKeys], claimed),
    toolCallIds,
    groups: entries.map(({ segmentIndex, groupIndex }) => ({
      segmentIndex,
      groupIndex,
    })),
    partial,
  }
}
