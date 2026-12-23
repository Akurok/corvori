import type { RowTransition } from './row-expansion-state'
import type { MessageRow } from './rows'
import { isTranscriptDividerRow } from './sender-groups'

type NoteRow = Extract<MessageRow, { kind: 'hidden' | 'note-group' }>

/** Groups consecutive notes and attaches them to nearby message surfaces. */
export function groupNoteRows(
  rows: MessageRow[],
  keepIndividual: (messageId: string) => boolean,
): MessageRow[] {
  const result: MessageRow[] = []
  let index = 0
  while (index < rows.length) {
    const first = rows[index]
    if (first.kind !== 'hidden' || keepIndividual(first.messageId)) {
      result.push(first)
      index++
      continue
    }
    let end = index + 1
    while (
      rows[end]?.kind === 'hidden'
      && rows[end].senderGroupId === first.senderGroupId
      && !keepIndividual(rows[end].messageId)
    ) {
      end++
    }
    const count = end - index
    if (count === 1) {
      result.push(first)
    } else {
      const key = `notes:${first.messageId}`
      const members = rows.slice(index, end)
      result.push({
        kind: 'note-group',
        key,
        messageId: first.messageId,
        messageIds: members.map((row) => row.messageId),
        ...(first.senderGroupId && { senderGroupId: first.senderGroupId }),
        ...(first.grouped && { grouped: true }),
      })
      for (const row of members) {
        if (row.kind === 'hidden') {
          result.push({ ...row, placement: 'grouped', noteGroupId: key })
        }
      }
    }
    index = end
  }
  return attachNoteRows(result, keepIndividual)
}

/** Keeps transcript order, folding trailing notes into their message footer. */
function attachNoteRows(
  rows: MessageRow[],
  keepIndividual: (messageId: string) => boolean,
): MessageRow[] {
  for (let start = 0; start < rows.length; start++) {
    if (!isNoteBoundaryRow(rows[start])) continue

    let end = start + 1
    while (isNoteBoundaryRow(rows[end])) end++

    const previousSurface = noteSurface(rows[start - 1])
    const nextSurface = noteSurface(rows[end])
    const trailingFooter = rows[start - 1]
    if (
      previousSurface
      && nextSurface !== previousSurface
      && trailingFooter?.kind === 'footer'
      && !trailingFooter.summary
    ) {
      const folded = foldTrailingFooterNotes(rows, start, keepIndividual)
      if (folded > 0) {
        start--
        continue
      }
      // Leave un-foldable chips (e.g. automatic compaction) outside the surface.
      start = end - 1
      continue
    }

    const surfaceId = previousSurface ?? nextSurface
    if (surfaceId) {
      for (let index = start; index < end; index++) {
        const row = rows[index]
        if (!isNoteBoundaryRow(row)) continue
        rows[index] = row.kind === 'hidden' && !row.noteGroupId
          ? { ...row, noteSurfaceId: surfaceId, placement: 'inline' }
          : { ...row, noteSurfaceId: surfaceId }
      }
    }
    start = end - 1
  }
  return rows
}

/** Folds a leading note or note group into the immediately preceding footer. */
function foldTrailingFooterNotes(
  rows: MessageRow[],
  start: number,
  keepIndividual: (messageId: string) => boolean,
): number {
  const footer = rows[start - 1]
  const first = rows[start]
  if (footer?.kind !== 'footer' || footer.notes || !first) return 0

  if (first.kind === 'note-group') {
    let foldEnd = start + 1
    while (
      rows[foldEnd]?.kind === 'hidden'
      && (rows[foldEnd] as Extract<MessageRow, { kind: 'hidden' }>).noteGroupId
        === first.key
    ) {
      foldEnd++
    }
    rows[start - 1] = {
      ...footer,
      notes: { key: first.key, messageIds: first.messageIds },
    }
    rows.splice(start, foldEnd - start)
    return foldEnd - start
  }

  if (first.kind === 'hidden' && !keepIndividual(first.messageId)) {
    rows[start - 1] = {
      ...footer,
      notes: { key: `notes:${first.messageId}`, messageIds: [first.messageId] },
    }
    rows.splice(start, 1)
    return 1
  }

  return 0
}

function noteSurface(row?: MessageRow) {
  if (!row || row.summary || row.kind === 'header' || isTranscriptDividerRow(row)) {
    return
  }
  return row.senderGroupId ?? row.messageId
}

/** Hides collapsed groups' children while retaining individual message rows. */
export function projectNoteRows(
  rows: MessageRow[],
  open: ReadonlySet<string>,
  transitions?: ReadonlyMap<string, RowTransition>,
): MessageRow[] {
  return rows.filter((row) => {
    if (row.kind !== 'hidden' || !row.noteGroupId) return true
    if (open.has(row.noteGroupId)) return true
    const transition = transitions?.get(row.noteGroupId)
    return (
      transition?.phase === 'closing' && transition.mountedRows.has(row.key)
    )
  })
}

export function isNoteBoundaryRow(row?: MessageRow): row is NoteRow {
  return row?.kind === 'hidden' || row?.kind === 'note-group'
}
