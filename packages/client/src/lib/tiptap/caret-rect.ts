import { TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

/** Reads the geometry of the native caret. */
export function readTextCaretRect(view: EditorView) {
  const { dom, state } = view
  const { selection } = state
  if (!view.editable || view.composing || !view.hasFocus()) return
  if (!(selection instanceof TextSelection) || !selection.empty) return

  const native = dom.ownerDocument.getSelection()
  if (!native?.isCollapsed || !native.rangeCount) return
  if (!dom.contains(native.anchorNode)) return
  const range = native.getRangeAt(0).getBoundingClientRect()
  return range.height && !range.width ? range : view.coordsAtPos(selection.head)
}
