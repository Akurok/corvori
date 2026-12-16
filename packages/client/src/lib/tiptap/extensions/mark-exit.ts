import { SOURCE_MARK } from '@/lib/tiptap/source-normalize'
import { Extension } from '@tiptap/core'
import { Mark } from '@tiptap/pm/model'
import type { EditorState } from '@tiptap/pm/state'

/** Preserves a caret stop on either side of a native formatting boundary. */
export const MarkExit = Extension.create({
  name: 'markExit',
  priority: 50,

  addKeyboardShortcuts() {
    const move = (direction: -1 | 1) => () => {
      const tr = stepCaretAcrossStyledEdge(this.editor.state, direction)
      if (!tr) return false
      this.editor.view.dispatch(tr)
      return true
    }
    return { ArrowLeft: move(-1), ArrowRight: move(1) }
  },
})

/** Selects the target side's typing style at the same document position. */
function stepCaretAcrossStyledEdge(state: EditorState, direction: -1 | 1) {
  const { selection, storedMarks } = state
  const { $from } = selection
  if (!selection.empty || !$from.parent.inlineContent) return null

  const active = styleMarks(storedMarks ?? $from.marks())
  const adjacent = direction < 0 ? $from.nodeBefore : $from.nodeAfter
  const target = styleMarks(adjacent?.marks ?? Mark.none)
  const other = styleMarks((direction < 0 ? $from.nodeAfter : $from.nodeBefore)?.marks ?? Mark.none)
  if (Mark.sameSet(active, target) || !Mark.sameSet(active, other)) return null

  return state.tr.setStoredMarks(target)
}

function styleMarks(marks: readonly Mark[]) {
  return marks.filter((mark) => mark.type.name !== SOURCE_MARK)
}
