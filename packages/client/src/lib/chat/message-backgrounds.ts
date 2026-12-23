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
  const surfaces = messageBackgroundGroups(rows)
  let range: MessageBackgroundRange | undefined

  for (const [index, row] of rows.entries()) {
    let group = options?.includeHeaders && row.kind === 'header'
      ? (row.summary ? undefined : (row.senderGroupId ?? row.messageId))
      : surfaces[index]
    // A group of notes can have no adjacent message surface.
    if (selected && !group && isNoteBoundaryRow(row)) {
      group = row.kind === 'hidden' ? (row.noteGroupId ?? row.key) : row.key
    }
    // A shared header can display thoughts from later messages in the group.
    const matchesSelection = !selected
      || (row.kind === 'header' && row.reasoning?.length
        ? row.reasoning.some((item) => selected.has(item.messageId))
        : selected.has(row.messageId))
    if (!group || !matchesSelection) {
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

/**
 * Resolves the surface drawn behind each row. Footers sit below their message
 * like headers sit above it, so a surface never starts or ends with a footer.
 * One stays inside only when the same surface continues after it.
 */
export function messageBackgroundGroups(
  rows: readonly MessageRow[],
): (string | undefined)[] {
  const groups = rows.map(messageBackgroundGroup)
  const following = followingContentGroups(rows, groups)
  let previous: string | undefined

  return groups.map((group, index) => {
    if (rows[index]!.kind !== 'footer') {
      previous = group
      return group
    }
    const enclosed = group === previous && group === following[index]
    return enclosed ? group : undefined
  })
}

/** Finds the surface of the next non-footer row after each row. */
function followingContentGroups(
  rows: readonly MessageRow[],
  groups: readonly (string | undefined)[],
) {
  const following: (string | undefined)[] = []
  let next: string | undefined
  for (let index = rows.length - 1; index >= 0; index--) {
    following[index] = next
    if (rows[index]!.kind !== 'footer') next = groups[index]
  }
  return following
}
