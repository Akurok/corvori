type Edit = { oldText: string; newText: string }
type Match = { start: number; end: number }
type Replacement = Match & { editIndex: number; newText: string }

export function applyEdits(content: string, edits: Edit[], filePath: string) {
  if (!edits.length) throw new Error('At least one edit is required')

  const normalized = normalizeForFuzzyMatch(content)
  const replacements = edits.map(({ oldText, newText }, editIndex) => {
    const target = normalizeToLf(oldText)
    if (!target) throw getEmptyOldTextError(filePath, editIndex, edits.length)

    const result = findText(content, normalized, target)
    if (typeof result === 'number') {
      if (!result) throw getNotFoundError(filePath, editIndex, edits.length)
      throw getDuplicateError(filePath, editIndex, edits.length, result)
    }
    return { ...result, editIndex, newText: normalizeToLf(newText) }
  })
  return replaceMatches(content, replacements, filePath)
}

function replaceMatches(content: string, edits: Replacement[], filePath: string) {
  edits.sort((a, b) => a.start - b.start)
  let cursor = 0
  const parts: string[] = []
  for (const [index, edit] of edits.entries()) {
    if (edit.start < cursor) {
      const previous = edits[index - 1]
      throw new Error(
        `edits[${previous.editIndex}] and edits[${edit.editIndex}] overlap in ${filePath}. Merge them into one edit or target disjoint regions.`,
      )
    }
    parts.push(content.slice(cursor, edit.start), edit.newText)
    cursor = edit.end
  }

  parts.push(content.slice(cursor))
  const output = parts.join('')
  if (output === content) throw getNoChangeError(filePath, edits.length)
  return output
}

/** Returns the original range or the match count for a missing or ambiguous target. */
function findText(
  content: string,
  normalized: string,
  target: string,
): Match | number {
  const exact = content.indexOf(target)
  const needle = normalizeForFuzzyMatch(target)
  const same = content === normalized && target === needle
  const index = same ? exact : normalized.indexOf(needle)
  const count = countOccurrences(normalized, needle, index)
  if (count > 1) return count
  if (exact !== -1) {
    const rawCount = same ? count : countOccurrences(content, target, exact)
    if (rawCount > 1) return rawCount
    return { start: exact, end: exact + target.length }
  }
  if (!count) return 0
  // Trimming "foo " at a line boundary must never match inside "foobar".
  const after = normalized[index + needle.length]
  if (after && after !== '\n' && /[^\S\n]$/u.test(target)) return 0
  const start = sourceOffset(content, normalized, index)
  const end = sourceOffset(content, normalized, index + needle.length)
  if (start < 0 || end <= start) return 0
  const slice = content.slice(start, end)
  return normalizeForFuzzyMatch(slice) === needle ? { start, end } : 0
}

function countOccurrences(text: string, target: string, first: number) {
  if (!target) return 0
  let count = 0
  for (let at = first; at >= 0; at = text.indexOf(target, at + 1)) count++
  return count
}

/** Line breaks survive folding. Map only the two boundary lines of a match. */
function sourceOffset(content: string, normalized: string, offset: number) {
  if (content === normalized) return offset
  let source = 0
  let line = 0
  while (true) {
    const next = normalized.indexOf('\n', line)
    if (next === -1 || next >= offset) break
    source = content.indexOf('\n', source) + 1
    line = next + 1
  }
  const column = offset - line
  if (!column) return source
  const end = content.indexOf('\n', source)
  const original = content.slice(source, end < 0 ? undefined : end)
  return sourceColumn(original, column, source)
}

/** Never split a character expanded by NFKC, such as a ligature. */
function sourceColumn(line: string, column: number, start: number) {
  const folded = line.normalize('NFKC')
  if (line === folded) return start + column
  let width = 0
  let index = 0
  for (const [cluster] of line.matchAll(/\P{M}\p{M}*|\p{M}+/gu)) {
    width += cluster.normalize('NFKC').length
    index += cluster.length
    if (width < column) continue
    const prefix = line.slice(0, index).normalize('NFKC')
    return prefix === folded.slice(0, column) ? start + index : -1
  }
  return -1
}

/** Counts real lines without treating an empty file or final newline as another line. */
function diffLines(content: string): string[] {
  if (!content) return []
  const lines = content.split('\n')
  if (lines.at(-1) === '') lines.pop()
  return lines
}

const DIFF_CONTEXT = 3

/** Build a git-style unified diff with hunk headers and surrounding context. */
export function createUnifiedDiff(
  filePath: string,
  oldContent: string,
  newContent: string,
  context = DIFF_CONTEXT,
) {
  const oldLines = diffLines(oldContent)
  const newLines = diffLines(newContent)
  const ops = diffOps(oldLines, newLines)
  const finalNewlineChanged = oldContent.endsWith('\n') !== newContent.endsWith('\n') // prettier-ignore
  const lastOp = ops.at(-1)

  if (finalNewlineChanged && lastOp?.type === 'equal') {
    ops.splice(
      -1,
      1,
      { type: 'remove', text: lastOp.text },
      { type: 'add', text: lastOp.text },
    )
  }

  const hunks = buildHunks(ops, context)
  if (hunks.length === 0) return ''

  const out: string[] = [`--- ${filePath}`, `+++ ${filePath}`]
  for (const hunk of hunks) {
    out.push(
      `@@ -${hunk.oldCount ? hunk.oldStart : hunk.oldStart - 1},${hunk.oldCount} +${
        hunk.newCount ? hunk.newStart : hunk.newStart - 1
      },${hunk.newCount} @@`,
    )

    let oldNo = hunk.oldStart
    let newNo = hunk.newStart
    for (const line of hunk.lines) {
      const prefix = line.type === 'add' ? '+' : line.type === 'remove' ? '-' : ' '
      out.push(prefix + line.text)
      const oldEnd = line.type !== 'add'
        && oldNo === oldLines.length
        && !oldContent.endsWith('\n')
      const newEnd = line.type !== 'remove'
        && newNo === newLines.length
        && !newContent.endsWith('\n')
      if (oldEnd || newEnd) out.push('\\ No newline at end of file')
      if (line.type !== 'add') oldNo++
      if (line.type !== 'remove') newNo++
    }
  }

  return out.join('\n')
}

/** Whether a full file write would leave the existing content unchanged. */
export function isUnchangedWrite(previousContent: string, newContent: string) {
  return (
    normalizeToLf(stripBom(previousContent).text)
    === normalizeToLf(stripBom(newContent).text)
  )
}

export function detectLineEnding(content: string): '\r\n' | '\n' {
  return content.includes('\r\n') ? '\r\n' : '\n'
}

export function normalizeToLf(text: string) {
  return text.replace(/\r\n/g, '\n').replace(/\r/g, '\n')
}

const NEEDS_FUZZY_NORMALIZATION = /[^\x20-\x7e\n\t]|[ \t](?=\n|$)/

export function normalizeForFuzzyMatch(text: string) {
  if (!NEEDS_FUZZY_NORMALIZATION.test(text)) return text
  return text
    .normalize('NFKC')
    .split('\n')
    .map((line) => line.trimEnd())
    .join('\n')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2015\u2212]/g, '-')
    .replace(/[\u00A0\u2002-\u200A\u202F\u205F\u3000]/g, ' ')
}

export function restoreLineEndings(text: string, ending: '\r\n' | '\n') {
  return ending === '\r\n' ? text.replace(/\n/g, '\r\n') : text
}

export function stripBom(content: string) {
  return content.startsWith('\uFEFF')
    ? { bom: '\uFEFF', text: content.slice(1) }
    : { bom: '', text: content }
}

type DiffOp = { type: 'equal' | 'add' | 'remove'; text: string }

function diffOps(oldLines: string[], newLines: string[]): DiffOp[] {
  let prefix = 0
  while (
    prefix < oldLines.length
    && prefix < newLines.length
    && oldLines[prefix] === newLines[prefix]
  ) {
    prefix++
  }

  let oldEnd = oldLines.length
  let newEnd = newLines.length
  while (
    oldEnd > prefix
    && newEnd > prefix
    && oldLines[oldEnd - 1] === newLines[newEnd - 1]
  ) {
    oldEnd--
    newEnd--
  }

  const ops: DiffOp[] = []
  for (let i = 0; i < prefix; i++) {
    ops.push({ type: 'equal', text: oldLines[i] })
  }
  ops.push(
    ...diffMiddle(
      oldLines.slice(prefix, oldEnd),
      newLines.slice(prefix, newEnd),
    ),
  )
  for (let i = oldEnd; i < oldLines.length; i++) {
    ops.push({ type: 'equal', text: oldLines[i] })
  }

  return ops
}

const MAX_MYERS_EDIT_DISTANCE = 2048

function diffMiddle(oldLines: string[], newLines: string[]): DiffOp[] {
  if (oldLines.length === 0) {
    return newLines.map((text) => ({ type: 'add' as const, text }))
  }
  if (newLines.length === 0) {
    return oldLines.map((text) => ({ type: 'remove' as const, text }))
  }

  const trace = myersTrace(oldLines, newLines)
  if (!trace) {
    return [
      ...oldLines.map((text) => ({ type: 'remove' as const, text })),
      ...newLines.map((text) => ({ type: 'add' as const, text })),
    ]
  }
  return backtrackMyers(oldLines, newLines, trace)
}

/** Computes a compact Myers shortest-edit trace, or null past the distance cap. */
function myersTrace(
  oldLines: string[],
  newLines: string[],
): Int32Array[] | null {
  const oldLen = oldLines.length
  const newLen = newLines.length
  const maxD = Math.min(oldLen + newLen, MAX_MYERS_EDIT_DISTANCE)
  const offset = maxD
  const v = new Int32Array(2 * maxD + 1)
  const trace: Int32Array[] = []

  for (let d = 0; d <= maxD; d++) {
    for (let k = -d; k <= d; k += 2) {
      const moveDown = k === -d || (k !== d && v[k - 1 + offset] < v[k + 1 + offset])
      let x = moveDown ? v[k + 1 + offset] : v[k - 1 + offset] + 1
      let y = x - k
      while (x < oldLen && y < newLen && oldLines[x] === newLines[y]) {
        x++
        y++
      }
      v[k + offset] = x
      if (x === oldLen && y === newLen) return trace
    }

    const snapshot = new Int32Array(d + 1)
    for (let i = 0; i <= d; i++) {
      snapshot[i] = v[-d + 2 * i + offset]
    }
    trace.push(snapshot)
  }

  return null
}

/** Reconstructs diff operations in forward order from a Myers trace. */
function backtrackMyers(
  oldLines: string[],
  newLines: string[],
  trace: Int32Array[],
): DiffOp[] {
  const ops: DiffOp[] = []
  let x = oldLines.length
  let y = newLines.length

  for (let d = trace.length; d > 0; d--) {
    const prev = trace[d - 1]
    const k = x - y
    const moveDown = k === -d || (k !== d && prev[(k + d - 2) >> 1] < prev[(k + d) >> 1])
    const prevK = moveDown ? k + 1 : k - 1
    const prevX = prev[(prevK + d - 1) >> 1]
    const prevY = prevX - prevK

    while (x > prevX && y > prevY) {
      x--
      y--
      ops.push({ type: 'equal', text: oldLines[x] })
    }

    if (x === prevX) {
      y--
      ops.push({ type: 'add', text: newLines[y] })
    } else {
      x--
      ops.push({ type: 'remove', text: oldLines[x] })
    }
  }

  while (x > 0 && y > 0) {
    x--
    y--
    ops.push({ type: 'equal', text: oldLines[x] })
  }

  ops.reverse()
  return ops
}

type HunkLine = { type: DiffOp['type']; text: string }
type Hunk = {
  oldStart: number
  oldCount: number
  newStart: number
  newCount: number
  lines: HunkLine[]
}

function buildHunks(ops: DiffOp[], context: number): Hunk[] {
  if (!ops.some((op) => op.type !== 'equal')) return []

  const keep = new Array<boolean>(ops.length).fill(false)
  ops.forEach((op, index) => {
    if (op.type === 'equal') return
    const from = Math.max(0, index - context)
    const to = Math.min(ops.length - 1, index + context)
    for (let k = from; k <= to; k++) keep[k] = true
  })

  const hunks: Hunk[] = []
  let oldNo = 1
  let newNo = 1
  let current: Hunk | null = null

  ops.forEach((op, index) => {
    if (keep[index]) {
      current ??= {
        oldStart: oldNo,
        oldCount: 0,
        newStart: newNo,
        newCount: 0,
        lines: [],
      }
      current.lines.push({ type: op.type, text: op.text })
      if (op.type !== 'add') current.oldCount++
      if (op.type !== 'remove') current.newCount++
    } else if (current) {
      hunks.push(current)
      current = null
    }
    if (op.type !== 'add') oldNo++
    if (op.type !== 'remove') newNo++
  })
  if (current) hunks.push(current)

  return hunks
}

function getEmptyOldTextError(
  filePath: string,
  editIndex: number,
  totalEdits: number,
) {
  if (totalEdits === 1) {
    return new Error(`oldText must not be empty in ${filePath}.`)
  }
  return new Error(
    `edits[${editIndex}].oldText must not be empty in ${filePath}.`,
  )
}

function getNotFoundError(
  filePath: string,
  editIndex: number,
  totalEdits: number,
) {
  if (totalEdits === 1) {
    return new Error(
      `Could not find the exact text in ${filePath}. The oldText must match exactly including all whitespace and newlines.`,
    )
  }
  return new Error(
    `Could not find edits[${editIndex}] in ${filePath}. The oldText must match exactly including all whitespace and newlines.`,
  )
}

function getDuplicateError(
  filePath: string,
  editIndex: number,
  totalEdits: number,
  occurrences: number,
) {
  if (totalEdits === 1) {
    return new Error(
      `Found ${occurrences} occurrences of the text in ${filePath}. The text must be unique. Please provide more context to make it unique.`,
    )
  }
  return new Error(
    `Found ${occurrences} occurrences of edits[${editIndex}] in ${filePath}. Each oldText must be unique. Please provide more context to make it unique.`,
  )
}

function getNoChangeError(filePath: string, totalEdits: number) {
  if (totalEdits === 1) {
    return new Error(
      `No changes made to ${filePath}. The replacement produced identical content.`,
    )
  }
  return new Error(
    `No changes made to ${filePath}. The replacements produced identical content.`,
  )
}
