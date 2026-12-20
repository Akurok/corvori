export type NoteBlockTag = 'system-note' | 'system-reminder'

export type NoteSegment =
  | { kind: 'block'; tag: NoteBlockTag; content: string }
  | { kind: 'text'; content: string }

type Fence = { char: '`' | '~'; length: number }

const OPEN_TAG_RE = /^<(system-note|system-reminder)>$/
const SINGLE_LINE_RE = /^<(system-note|system-reminder)>(.*)<\/\1>$/
const FENCE_OPEN_RE = /^ {0,3}(`{3,}|~{3,})(.*)$/

function matchOpenTag(line: string): NoteBlockTag | null {
  const match = OPEN_TAG_RE.exec(line.trim())
  return match ? (match[1] as NoteBlockTag) : null
}

function matchSingleLineBlock(
  line: string,
): { tag: NoteBlockTag; content: string } | null {
  const match = SINGLE_LINE_RE.exec(line.trim())
  if (!match) return null
  return { tag: match[1] as NoteBlockTag, content: match[2]!.trim() }
}

function updateFence(line: string, active: Fence | null): Fence | null {
  if (!active) {
    const open = FENCE_OPEN_RE.exec(line)
    if (!open) return null
    const marker = open[1]!
    const info = open[2]!
    // CommonMark forbids backticks in the info string of a backtick fence.
    if (marker[0] === '`' && info.includes('`')) return null
    return { char: marker[0] as '`' | '~', length: marker.length }
  }

  const trimmed = line.replace(/^ {0,3}/, '').trimEnd()
  const closes = trimmed.length >= active.length
    && [...trimmed].every((ch) => ch === active.char)
  return closes ? null : active
}

function findClosingLine(
  lines: string[],
  startIndex: number,
  tag: NoteBlockTag,
): number {
  const closeTag = `</${tag}>`
  let fence: Fence | null = null

  for (let i = startIndex; i < lines.length; i++) {
    const line = lines[i]!
    if (!fence && line.trim() === closeTag) return i
    fence = updateFence(line, fence)
  }

  return -1
}

function flushText(segments: NoteSegment[], lines: string[]): void {
  if (lines.length === 0) return
  const content = lines.join('\n').replace(/^\n+|\n+$/g, '')
  lines.length = 0
  if (content.trim()) segments.push({ kind: 'text', content })
}

/** Splits stored note text into decorated wrapper blocks and plain text segments. */
export function parseNoteBlocks(text: string): NoteSegment[] {
  const lines = text.replace(/\r\n/g, '\n').split('\n')
  const segments: NoteSegment[] = []
  const pending: string[] = []
  let fence: Fence | null = null

  for (let i = 0; i < lines.length; i++) {
    const line = lines[i]!
    if (!fence) {
      const single = matchSingleLineBlock(line)
      if (single) {
        flushText(segments, pending)
        segments.push({ kind: 'block', tag: single.tag, content: single.content })
        continue
      }

      const tag = matchOpenTag(line)
      const closeIndex = tag ? findClosingLine(lines, i + 1, tag) : -1
      if (tag && closeIndex !== -1) {
        flushText(segments, pending)
        segments.push({
          kind: 'block',
          tag,
          content: lines.slice(i + 1, closeIndex).join('\n'),
        })
        i = closeIndex
        continue
      }
    }

    pending.push(line)
    fence = updateFence(line, fence)
  }

  flushText(segments, pending)
  return segments
}
