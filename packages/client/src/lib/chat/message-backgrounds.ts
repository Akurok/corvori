import { isNoteBoundaryRow } from './note-rows'
import type { MessageRow } from './rows'
import { isTranscriptDividerRow } from './sender-groups'

export type MessageBackgroundRange = {
  first: number
  last: number
  paletteMessageId: string
  messages: MessageBackgroundSpan[]
}

type MessageBackgroundSpan = {
  first: number
  last: number
  messageId: string
}

export type MessageBackgroundOptions = {
  /** Include header rows in computed ranges (used when backgrounds are off). */
  includeHeaders?: boolean
}

/** Finds contiguous surfaces in the projected transcript, including open details. */
export function messageBackgroundRanges(
  rows: readonly MessageRow[],
  selected?: ReadonlySet<string>,
  options?: MessageBackgroundOptions,
): MessageBackgroundRange[] {
  const ranges: MessageBackgroundRange[] = []
  let range: MessageBackgroundRange | undefined

  for (const [index, row] of rows.entries()) {
    let group = options?.includeHeaders && row.kind === 'header'
      ? (row.summary ? undefined : (row.senderGroupId ?? row.messageId))
      : messageBackgroundGroup(row)
    // A group of notes can have no adjacent message surface.
    if (selected && !group && isNoteBoundaryRow(row)) {
      group = row.kind === 'hidden' ? (row.noteGroupId ?? row.key) : row.key
    }
    // A shared header can display a thought from a later message.
    const owner = row.kind === 'header'
      ? (row.reasoning?.messageId ?? row.messageId)
      : row.messageId
    if (!group || (selected && !selected.has(owner))) {
      range = undefined
      continue
    }

    if (range?.paletteMessageId !== group) {
      range = {
        first: index,
        last: index,
        paletteMessageId: group,
        messages: [],
      }
      ranges.push(range)
    } else {
      range.last = index
    }
    const lastMessage = range.messages.at(-1)
    if (lastMessage?.messageId === row.messageId) {
      lastMessage.last = index
    } else {
      range.messages.push({
        first: index,
        last: index,
        messageId: row.messageId,
      })
    }
  }
  return ranges
}

/** Returns the message surface for content and attached notes. */
export function messageBackgroundGroup(row?: MessageRow) {
  if (!row || row.summary || row.kind === 'header') return
  if (isTranscriptDividerRow(row)) return
  if (isNoteBoundaryRow(row)) return row.noteSurfaceId
  return row.senderGroupId ?? row.messageId
}

/** Snapshots every loaded member, including folded rows, in transcript order. */
export function avatarGroupSelection(
  rows: readonly MessageRow[],
  ids: readonly string[],
  headerId: string,
) {
  const members = new Set<string>()
  let noteCount = 0
  for (const row of rows) {
    // Group actions use sender membership for notes and detached headers.
    const group = row.kind === 'header'
      ? (row.summary ? undefined : row.messageId)
      : isNoteBoundaryRow(row)
      ? row.senderGroupId
      : messageBackgroundGroup(row)
    if (group !== headerId) continue
    members.add(row.messageId)
    if (row.kind === 'hidden') noteCount++
  }
  const messageIds = ids.filter((id) => members.has(id))
  if (messageIds.length < 2) return
  const first = ids.indexOf(messageIds[0]!)
  const last = ids.indexOf(messageIds.at(-1)!)
  return {
    messageIds,
    noteCount,
    includesGap: last - first + 1 > messageIds.length,
  }
}
