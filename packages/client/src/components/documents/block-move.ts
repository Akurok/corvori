import type { Editor } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'
import { type EditorState, Selection, type Transaction } from '@tiptap/pm/state'
import { ReplaceAroundStep } from '@tiptap/pm/transform'
import { writingBlocks } from './writing-preview'

/** Treat a pending rewrite and all of its source paragraphs as one movable unit. */
export function blockRange(state: EditorState, start: number) {
  const writing = writingBlocks(state)
  if (writing && start >= writing.from && start < writing.to) {
    return { ...writing, writing: true }
  }
  const node = state.doc.nodeAt(start)
  if (node) return { from: start, to: start + node.nodeSize, writing: false }
}

type BlockRange = NonNullable<ReturnType<typeof blockRange>>

/** Keep the source in the preserved gap so its mapped range and widgets survive undo. */
function moveWriting(tr: Transaction, { from, to }: BlockRange, dest: number) {
  const up = dest < from
  const neighbors = up ? tr.doc.slice(dest, from) : tr.doc.slice(to, dest)
  tr.step(new ReplaceAroundStep(
    Math.min(from, dest),
    Math.max(to, dest),
    from,
    to,
    neighbors,
    up ? 0 : neighbors.size,
  ))
}

export function placeBlock(
  editor: Editor,
  block: BlockRange,
  dest: number,
  scroll = false,
) {
  const { from, to, writing } = block
  if (!editor.isEditable || (dest >= from && dest <= to)) return false
  const { doc, tr, selection } = editor.state
  if (writing) {
    moveWriting(tr, block, dest)
  } else {
    const node = doc.nodeAt(from)
    if (!node) return false
    tr.delete(from, to)
    const next = tr.mapping.map(dest)
    tr.insert(next, node)
    if (selection.from > from && selection.from < to) {
      const caret = tr.doc.resolve(next + selection.from - from)
      tr.setSelection(Selection.near(caret))
    }
  }
  if (scroll) tr.scrollIntoView()
  editor.view.dispatch(closeHistory(tr))
  editor.view.dispatch(closeHistory(editor.state.tr))
  return true
}

export function moveBlock(editor: Editor, direction: -1 | 1) {
  const { doc, selection } = editor.state
  if (!selection.$from.depth) return false
  const block = blockRange(editor.state, selection.$from.before(1))
  if (!block) return false
  const up = direction < 0
  const edge = up ? block.from : block.to
  const at = doc.resolve(edge)
  const neighbor = up ? at.nodeBefore : at.nodeAfter
  if (!neighbor) return false
  const other = blockRange(editor.state, up ? edge - neighbor.nodeSize : edge)
  return !!other && placeBlock(editor, block, up ? other.from : other.to, true)
}
