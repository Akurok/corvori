import type { MessageStore } from '@/lib/chat/message-store'
import { isPendingMessage } from '@/lib/chat/messages'
import { groupPartAddresses } from '@/lib/chat/parts'
import { type MessageRow, type SegmentGroups, segmentGroupsFor } from '@/lib/chat/rows'
import type { DeleteWorkGroupArgs } from '@cv/convex/validators/messages'
import { isMessageContent, partRemovalFilter, transcriptPartKey } from '@cv/core/transcript-parts'

import type { DeletionSelection } from './deletion-target'

type WorkDeletionStore = Pick<
  MessageStore,
  'getRows' | 'getIds' | 'getMessage' | 'getMessageMetadata'
>

type WorkSummaryRow = Extract<MessageRow, { kind: 'work' }>
type DetailRow = Extract<MessageRow, { kind: 'group' }>
type MessageSelection = DeleteWorkGroupArgs['selections'][number]

/** Uses folded rows so closed summaries include the same parts as open ones. */
export function resolveWorkDeletion(
  row: WorkSummaryRow,
  store: WorkDeletionStore,
): DeletionSelection {
  const rows = store.getRows()
  const members = new Map<string, DetailRow[]>()
  for (const detail of rows) {
    if (detail.kind !== 'group' || detail.workId !== row.work.id) continue
    const existing = members.get(detail.messageId)
    if (existing) existing.push(detail)
    else members.set(detail.messageId, [detail])
  }

  const header = rows.find((candidate) => {
    if (candidate.kind !== 'header' || !candidate.reasoning) return false
    const { messageId, segmentIndex, groupIndex } = candidate.reasoning
    return members
      .get(messageId)
      ?.some(
        (detail) =>
          detail.segmentIndex === segmentIndex
          && detail.groupIndex === groupIndex,
      )
  })
  const reasoning = header?.kind === 'header' ? header.reasoning : undefined
  const highlight = {
    workId: row.work.id,
    header: reasoning && { ...reasoning, surface: 'header' as const },
  }

  const selections: MessageSelection[] = []
  const ids = store.getIds()
  let hasLaterParts = false
  for (const id of ids) {
    const details = members.get(id)
    if (!details) continue
    const selection = selectWorkParts(id, details, store, !selections.length)
    if (!selection) return { highlight, deletion: null }
    hasLaterParts ||= selection.hasOtherParts
    selections.push(selection.parts)
  }

  const first = selections[0]
  const from = first?.segments[0]
  if (!first || !from || selections.length !== members.size) {
    return { highlight, deletion: null }
  }

  const last = selections.at(-1)!
  const spansOtherMessages =
    ids.indexOf(last.messageId) - ids.indexOf(first.messageId) + 1
    > selections.length
  return {
    highlight,
    deletion: {
      kind: 'work',
      messageId: first.messageId,
      label: 'Delete Group',
      noun: 'work group',
      partial: row.work.partial,
      args: { selections },
      from,
      hasLaterParts: hasLaterParts || spansOtherMessages,
    },
  }
}

function selectWorkParts(
  messageId: string,
  details: DetailRow[],
  store: WorkDeletionStore,
  firstMessage: boolean,
) {
  const message = store.getMessage(messageId)
  const record = store.getMessageMetadata(messageId)
  if (!message || !record || isPendingMessage(message)) return

  const slices = segmentGroupsFor(message, record)
  const segments = new Map<number, MessageSelection['segments'][number]>()
  // A late shell report can appear earlier on screen than in storage.
  details.sort((a, b) =>
    a.segmentIndex - b.segmentIndex || a.groupIndex - b.groupIndex
  )
  for (const { segmentIndex, groupIndex } of details) {
    const slice = slices.find((entry) => entry.segmentIndex === segmentIndex)
    const group = slice?.groups[groupIndex]
    if (!group || !slice) return
    const addresses = groupPartAddresses(segmentIndex, slice.parts, group)
    if (!addresses.length) return
    let selection = segments.get(segmentIndex)
    if (!selection) {
      selection = {
        addresses: [],
        expected: {
          keys: [],
          version: record.selectedVersion,
          partCount: slice.parts.length,
        },
      }
      segments.set(segmentIndex, selection)
    }
    selection.addresses.push(...addresses)
    for (const { partIndex } of addresses) {
      selection.expected.keys.push(transcriptPartKey(slice.parts[partIndex]))
    }
  }
  const parts: MessageSelection = {
    messageId: messageId as MessageSelection['messageId'],
    segments: [...segments.values()],
  }
  const unloadedInRange = record.hasNewerSegments
    || (!firstMessage && record.hasOlderSegments)
  const hasOtherParts = unloadedInRange
    || hasUnselectedContent(slices, parts, firstMessage)
  return { parts, hasOtherParts }
}

/** Checks whether deleting to the end would also remove content outside the group. */
function hasUnselectedContent(
  slices: SegmentGroups[],
  selection: MessageSelection,
  firstMessage: boolean,
) {
  const addresses = selection.segments.flatMap((segment) => segment.addresses)
  const selected = partRemovalFilter(addresses)
  const inRange = firstMessage
    ? partRemovalFilter([], addresses[0])
    : () => true
  return slices.some(({ segmentIndex, parts }) =>
    parts.some((part, i) =>
      inRange(segmentIndex, i) && !selected(segmentIndex, i)
      && isMessageContent(part)
    )
  )
}
