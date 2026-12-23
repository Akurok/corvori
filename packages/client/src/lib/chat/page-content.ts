import type { MessageStore } from './message-store'
import { isOptimisticMessageId } from './message-uploads'
import { isRenderablePartGroup } from './parts'
import { type MessageRow, segmentGroupsFor } from './rows'
import type { MessageRecord } from './types'

type MessageReader = Pick<MessageStore, 'getMessage' | 'getMessageMetadata'>
type GroupRow = Extract<MessageRow, { kind: 'group' }>
export type PageDirection = 'older' | 'newer'

export type PageBoundary = {
  id: string
  position: string
  segmentIndex: number
}

/** Checks whether a transcript position lies beyond an edge in this direction. */
export function isBeyondBoundary(
  candidate: PageBoundary,
  edge: PageBoundary,
  direction: PageDirection,
): boolean {
  const order = candidate.position === edge.position
    ? candidate.segmentIndex - edge.segmentIndex
    : candidate.position < edge.position
    ? -1
    : 1
  return direction === 'older' ? order < 0 : order > 0
}

/** Finds the transcript edge even when work grouping moves individual rows. */
export function loadedBoundary(
  records: ReadonlyMap<string, MessageRecord>,
  direction: PageDirection,
): PageBoundary | null {
  let edge: PageBoundary | null = null
  for (const [id, record] of records) {
    if (isOptimisticMessageId(id)) continue
    const segment = direction === 'older'
      ? record.segments[0]
      : record.segments.at(-1)
    const boundary = {
      id,
      position: record.position,
      segmentIndex: segment?.index ?? 0,
    }
    if (!edge || isBeyondBoundary(boundary, edge, direction)) edge = boundary
  }
  return edge
}

/** Detects newly fetched body content using the transcript's projected rows. */
export function hasVisiblePageContent(
  rows: readonly MessageRow[],
  edge: PageBoundary,
  direction: PageDirection,
  reader: MessageReader,
  openWork: ReadonlySet<string>,
): boolean {
  return rows.some((row) => {
    if (
      row.kind === 'footer'
      && row.notes?.messageIds.some((id) => {
        const noteRecord = reader.getMessageMetadata(id)
        return Boolean(
          noteRecord && rowIsBeyondBoundary(row, noteRecord, edge, direction),
        )
      })
    ) {
      return true
    }
    const record = reader.getMessageMetadata(row.messageId)
    if (!record || !rowIsBeyondBoundary(row, record, edge, direction)) {
      return false
    }
    switch (row.kind) {
      case 'group':
        return isExposedGroup(row, record, reader, openWork)
      case 'hidden':
      case 'note-group':
      case 'context-reset':
      case 'presence':
      case 'reply':
      case 'plan':
      case 'changes':
        return true
      case 'footer':
        return Boolean(record.metadata?.error)
      default:
        return false
    }
  })
}

/** Excludes folded children retained temporarily for their closing animation. */
function isExposedGroup(
  row: GroupRow,
  record: MessageRecord,
  reader: MessageReader,
  openWork: ReadonlySet<string>,
): boolean {
  const message = reader.getMessage(row.messageId)
  if (!message) return false
  const slice = segmentGroupsFor(message, record).find(
    (slice) => slice.segmentIndex === row.segmentIndex,
  )
  const group = slice?.groups[row.groupIndex]
  const exposed = !row.workId || openWork.has(row.workId)
    || row.promotedToolCallIds?.length
  return Boolean(group && isRenderablePartGroup(group) && exposed)
}

function rowIsBeyondBoundary(
  row: MessageRow,
  record: MessageRecord,
  edge: PageBoundary,
  direction: PageDirection,
): boolean {
  const hasSegment = row.kind === 'group' || row.kind === 'plan'
  if (row.messageId === edge.id && !hasSegment) return false
  const position = {
    id: row.messageId,
    position: record.position,
    segmentIndex: hasSegment ? row.segmentIndex : 0,
  }
  return isBeyondBoundary(position, edge, direction)
}
