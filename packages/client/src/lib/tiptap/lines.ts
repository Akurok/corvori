import { Fragment, type Node, type ResolvedPos, type Schema } from '@tiptap/pm/model'
import { TextSelection, type EditorState, type Transaction } from '@tiptap/pm/state'
import { canSplit } from '@tiptap/pm/transform'

/** A single line within a text block, as its hard breaks delimit it. */
export type BlockLine = {
  /** Document position the line starts at. */
  start: number
  text: string
}

/** A document range as a pair of positions. */
export type PositionRange = { from: number; to: number }

/** The line the caret sits on, split at the caret. */
export type CaretLine = BlockLine & {
  before: string
  after: string

}

/**
 * Splits a text block into its lines, i.e. on a hard break or on a newline
 * within the text itself.
 */
export function blockLines(parent: Node, parentStart: number): BlockLine[] {
  const lines: BlockLine[] = []
  let start = parentStart
  let text = ''

  // Ends the current line on the break occupying `breakPos`
  function breakLine(breakPos: number): void {
    lines.push({ start, text })
    text = ''
    start = breakPos + 1
  }

  parent.forEach((child, offset) => {
    const childStart = parentStart + offset
    if (child.type.name === 'hardBreak') {
      breakLine(childStart)
    } else if (child.isText && child.text) {
      let at = childStart
      child.text.split('\n').forEach((part, index) => {
        if (index > 0) breakLine(at - 1)
        text += part
        at += part.length + 1
      })
    } else {
      text += ' '
    }
  })

  lines.push({ start, text })
  return lines
}

/** The line the caret sits on, if it sits in a text block at all. */
export function caretLine(state: EditorState): CaretLine | null {
  const { from } = state.selection
  const $from = state.doc.resolve(from)
  if (!$from.parent.isTextblock) return null

  const lines = blockLines($from.parent, $from.start())
  const index = lines.findIndex(
    (line) => from >= line.start && from <= line.start + line.text.length,
  )
  if (index === -1) return null

  const line = lines[index]
  const column = from - line.start
  return {
    ...line,
    before: line.text.slice(0, column),
    after: line.text.slice(column),
  }
}

/** Whether the position sits in a paragraph the document holds directly. */
export function inTopLevelParagraph($pos: ResolvedPos): boolean {
  return $pos.depth === 1 && $pos.parent.type.name === 'paragraph'
}

/** Creates editable paragraphs without applying Markdown syntax. */
export function literalLines(schema: Schema, text: string): Fragment {
  return Fragment.fromArray(
    text.split(/\r\n?|\n/).map((line) =>
      schema.nodes.paragraph.create(null, line ? schema.text(line) : null)
    ),
  )
}

/** Splits prose at the caret and puts each inserted line in its own paragraph. */
export function insertParagraphLines(
  tr: Transaction,
  from: number,
  lines: readonly string[],
): boolean {
  const { paragraph } = tr.doc.type.schema.nodes
  const types = [{ type: paragraph }]
  if (!lines.length || !canSplit(tr.doc, from, 1, types)) return false

  // Split from the end so the last new paragraph takes the existing suffix.
  for (const line of [...lines].reverse()) {
    tr.split(from, 1, types)
    if (line) tr.insertText(line, from + 2)
  }
  tr.setSelection(TextSelection.create(tr.doc, from + 2 + lines[0].length))
  return true
}
