import type { MessageStore } from '@/lib/chat/message-store'
import { groupPartAddresses, isRenderablePartGroup } from '@/lib/chat/parts'
import { type MessageRow, segmentGroupsFor } from '@/lib/chat/rows'
import type { DeleteWorkGroupArgs } from '@cv/convex/validators/messages'
import { transcriptPartKey } from '@cv/core/transcript-parts'

import type { DeletionSelection } from './deletion-target'

type WorkSummaryRow = Extract<MessageRow, { kind: 'work' }>
type DetailRow = Extract<MessageRow, { kind: 'group' }>
type MessageSelection = DeleteWorkGroupArgs['selections'][number]

/** Uses folded rows so closed summaries include the same parts as open ones. */
export function resolveWorkDeletion(
  row: WorkSummaryRow,
  store: MessageStore,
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
          detail.segmentIndex === segmentIndex &&
          detail.groupIndex === groupIndex,
      )
  })
  const reasoning = header?.kind === 'header' ? header.reasoning : undefined
  const highlight = {
    workId: row.work.id,
    header: reasoning && { ...reasoning, surface: 'header' as const },
  }

  const selections: MessageSelection[] = []
  for (const id of store.getIds()) {
    const details = members.get(id)
    if (!details) continue
    const selection = selectWorkParts(id, details, store)
    if (!selection) return { highlight, deletion: null }
    selections.push(selection)
  }

  const first = selections[0]
  const from = first?.segments[0]
  if (!first || !from || selections.length !== members.size)
    return { highlight, deletion: null }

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
      hasLaterParts: hasWorkTail(members.get(first.messageId)!.at(-1)!, store),
    },
  }
}

function selectWorkParts(
  messageId: string,
  details: DetailRow[],
  store: MessageStore,
): MessageSelection | undefined {
  const message = store.getMessage(messageId)
  const record = store.getMessageMetadata(messageId)
  if (!message || !record) return

  const slices = segmentGroupsFor(message, record)
  const segments = new Map<number, MessageSelection['segments'][number]>()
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
  return {
    messageId: messageId as MessageSelection['messageId'],
    segments: [...segments.values()],
  }
}

function hasWorkTail(last: DetailRow, store: MessageStore) {
  const message = store.getMessage(last.messageId)
  const record = store.getMessageMetadata(last.messageId)
  if (!message || !record) return false
  return (
    record.hasNewerSegments ||
    segmentGroupsFor(message, record).some(
      ({ segmentIndex, groups }) =>
        segmentIndex >= last.segmentIndex &&
        groups.some(
          (group, index) =>
            (segmentIndex > last.segmentIndex || index > last.groupIndex) &&
            isRenderablePartGroup(group),
        ),
    )
  )
}
