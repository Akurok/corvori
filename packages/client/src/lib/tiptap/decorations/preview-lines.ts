import type { Node } from '@tiptap/pm/model'
import type { Mapping } from '@tiptap/pm/transform'
import { Decoration } from '@tiptap/pm/view'

type SourceMatch = { start: number; end: number }
type PreviewLine = { pos: number; size: number; offset: number; end: number }

export type PreviewRows = {
  from: number
  to: number
  rows: PreviewLine[]
}

/** Locates multiline preview source across complete, adjacent prose paragraphs. */
export function multilinePreviews<T extends SourceMatch>(
  doc: Node,
  scan: (source: string) => T[],
  hasTrigger?: (line: string) => boolean,
): (T & PreviewRows)[] {
  const matches: (T & PreviewRows)[] = []
  let lines: PreviewLine[] = []
  let texts: string[] = []
  let length = 0
  let triggered = !hasTrigger

  const flush = () => {
    if (lines.length > 1 && triggered) {
      for (const match of scan(texts.join('\n'))) {
        const first = lines.findIndex(({ offset }) => offset === match.start)
        const last = lines.findIndex(({ end }) => end === match.end)
        if (first < 0 || last <= first) continue
        const rows = lines.slice(first, last + 1)
        const tail = rows.at(-1)!
        matches.push({
          ...match,
          rows,
          from: rows[0].pos + 1,
          to: tail.pos + tail.size - 1,
        })
      }
    }
    texts = []
    lines = []
    length = 0
    triggered = !hasTrigger
  }

  doc.forEach((node, pos) => {
    if (
      node.type.name !== 'paragraph' || node.childCount > 1
      || node.firstChild?.marks.length
    ) {
      flush()
      return
    }
    const text = node.textContent
    if (lines.length) length += 1
    const offset = length
    length += text.length
    texts.push(text)
    if (!triggered && hasTrigger!(text)) triggered = true
    lines.push({ pos, offset, end: length, size: node.nodeSize })
  })
  flush()
  return matches
}

/** Fits a collapsed multiline preview into one row until its source is entered. */
export function hidePreviewRows(rows: PreviewLine[] | undefined) {
  return rows?.slice(1).map(({ pos, size }) =>
    Decoration.node(pos, pos + size, { class: 'tiptap-preview-continuation' })
  ) ?? []
}

/** Identifies every source row for explicit vertical entry into a preview. */
export function containsPreviewRow(
  span: { rows?: PreviewLine[]; from: number; to: number },
  pos: number,
  size: number,
) {
  return span.rows?.some((row) => row.pos === pos)
    ?? (span.from === pos + 1 && span.to === pos + size - 1)
}

/** Shifts cached preview spans across a presentation-only transaction. */
export function mapPreviewSpans<
  T extends { from: number; to: number; rows?: PreviewLine[] },
>(
  spans: readonly T[],
  mapping: Mapping,
): { spans: T[]; boundaryInserted: boolean } {
  let boundaryInserted = false
  const mapped = spans.map((span) => {
    const fromLeft = mapping.map(span.from, -1)
    const from = mapping.map(span.from, 1)
    if (fromLeft !== from) boundaryInserted = true
    const to = mapping.map(span.to, -1)
    const rows = span.rows?.map((row) => {
      const pos = mapping.map(row.pos, 1)
      const size = mapping.map(row.pos + row.size, -1) - pos
      return { ...row, pos, size }
    })
    return rows ? { ...span, from, to, rows } : { ...span, from, to }
  })
  return { spans: mapped, boundaryInserted }
}
