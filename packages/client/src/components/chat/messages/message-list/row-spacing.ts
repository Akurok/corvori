import { messageBackgroundGroup } from '@/lib/chat/message-backgrounds'
import { isNoteBoundaryRow } from '@/lib/chat/note-rows'
import type { MessageRow } from '@/lib/chat/rows'
import { isTranscriptDividerRow } from '@/lib/chat/sender-groups'

function startsSenderGroup(row: MessageRow, previousRow: MessageRow) {
  if (row.grouped || row.messageId === previousRow.messageId) return false

  // A collapsed summary can represent several messages from the same sender.
  const group = row.senderGroupId ?? row.messageId
  const previousGroup = previousRow.senderGroupId ?? previousRow.messageId
  return group !== previousGroup
}

function isCollapsibleWorkDetail(row: MessageRow) {
  return row.kind === 'group' && row.workId && !row.promotedToolCallIds
}

/** Keeps the gap before a stacked summary inside the collapsing details. */
export function getWorkDetailTrailingSpacing(
  row?: MessageRow,
  nextRow?: MessageRow,
) {
  if (!row || !isCollapsibleWorkDetail(row) || nextRow?.kind !== 'work') return
  if (!startsSenderGroup(nextRow, row)) return 'var(--message-block-gap)'
}

/** Chooses gaps whose values live in styles/messages.css. */
export function getRowSpacing(row?: MessageRow, previousRow?: MessageRow) {
  if (!row || row.kind === 'footer') return

  if (
    previousRow
    && (isTranscriptDividerRow(row) || isTranscriptDividerRow(previousRow))
  ) {
    return 'var(--message-sender-gap)'
  }

  if (row.kind === 'hidden' && row.noteGroupId) {
    return previousRow?.key === row.noteGroupId
      ? 'var(--work-header-gap)'
      : 'var(--work-row-gap)'
  }

  const isSummary = row.kind === 'group' && row.summary
  const isBesideNote = isNoteBoundaryRow(row) || isNoteBoundaryRow(previousRow)
  if (previousRow && isBesideNote) {
    const hasAttachedNote = row.noteSurfaceId || previousRow.noteSurfaceId
    const sharesSurface = messageBackgroundGroup(row)
      === messageBackgroundGroup(previousRow)
    if (!hasAttachedNote || sharesSurface) return 'var(--message-note-gap)'
  }

  if (previousRow && (isBesideNote || startsSenderGroup(row, previousRow))) {
    return isSummary
      ? 'var(--message-compaction-gap)'
      : 'var(--message-sender-gap)'
  }

  if (isCollapsibleWorkDetail(row)) {
    return previousRow?.kind === 'work'
      ? 'var(--work-header-gap)'
      : 'var(--work-row-gap)'
  }
  if (!previousRow) return
  if (isSummary) return 'var(--message-compact-block-gap)'

  // Work summaries use header padding and any gap carried by the preceding details.
  const stacksWorkSummaries = row.kind === 'work'
    && (previousRow.kind === 'work'
      || previousRow.kind === 'footer'
      || isCollapsibleWorkDetail(previousRow))
  if (stacksWorkSummaries) return

  if (previousRow.kind === 'header') return 'var(--message-header-gap)'

  return 'var(--message-block-gap)'
}
