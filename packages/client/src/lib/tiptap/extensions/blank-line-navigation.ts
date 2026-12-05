import { readTextCaretRect } from '@/lib/tiptap/decorations/prose-caret'
import { type BlockLine, blockLines } from '@/lib/tiptap/lines'
import { Extension } from '@tiptap/core'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

type Direction = -1 | 1
type CaretColumn = { selection: TextSelection; x: number }

/** Makes empty lines between hard breaks reachable with the arrow keys. */
export const BlankLineNavigation = Extension.create({
  name: 'blankLineNavigation',

  addProseMirrorPlugins() {
    let column: CaretColumn | undefined
    return [new Plugin({
      props: {
        handleKeyDown(view, event) {
          const previous = column
          column = moveAcrossBlankLine(view, event, previous)
          return column !== undefined
        },
        handleDOMEvents: {
          pointerdown() {
            column = undefined
            return false
          },
        },
      },
    })]
  },
})

function moveAcrossBlankLine(
  view: EditorView,
  event: KeyboardEvent,
  previous: CaretColumn | undefined,
): CaretColumn | undefined {
  if (event.defaultPrevented || event.isComposing || view.composing) return
  if (event.altKey || event.ctrlKey || event.metaKey) return
  if (event.key !== 'ArrowUp' && event.key !== 'ArrowDown') return

  const { selection } = view.state
  if (!(selection instanceof TextSelection)) return
  if (!selection.empty && !event.shiftKey) return

  const direction = event.key === 'ArrowDown' ? 1 : -1
  const adjacent = findBlankLineStep(view, selection, direction)
  if (!adjacent) return

  const { line, caret } = adjacent
  const left = view.dom.getBoundingClientRect().left
  const x = previous?.selection === selection ? previous.x : caret.left - left
  const head = positionOnLine(view, line, left + x, direction)
  const anchor = event.shiftKey ? selection.anchor : head
  const { tr } = view.state
  const next = TextSelection.create(tr.doc, anchor, head)
  view.dispatch(tr.setSelection(next).scrollIntoView())
  return { selection: next, x }
}

/** Finds the neighboring line when either side of the break is empty. */
function findBlankLineStep(
  view: EditorView,
  selection: TextSelection,
  direction: Direction,
) {
  const { $head } = selection
  if ($head.parent.type.name !== 'paragraph') return
  const lines = blockLines($head.parent, $head.start())
  const index = lines.findIndex((line) => $head.pos <= lineEnd(line))
  if (index < 0) return
  const current = lines[index]!
  const line = lines[index + direction]
  if (!line || (current.text && line.text)) return

  const caret = (current.text && readTextCaretRect(view))
    || view.coordsAtPos($head.pos)
  if (current.text) {
    // Let the browser move between wrapped rows until it reaches the break.
    const edge = direction < 0
      ? view.coordsAtPos(current.start, 1)
      : view.coordsAtPos(lineEnd(current), -1)
    const center = (caret.top + caret.bottom) / 2
    if (center < edge.top || center > edge.bottom) return
  }

  return { line, caret }
}

function positionOnLine(
  view: EditorView,
  line: BlockLine,
  left: number,
  direction: Direction,
) {
  if (!line.text) return line.start

  const end = lineEnd(line)
  const edge = direction < 0 ? end : line.start
  const { top, bottom } = view.coordsAtPos(edge, -direction)
  const hit = view.posAtCoords({ left, top: (top + bottom) / 2 })
  if (!hit || hit.pos < line.start || hit.pos > end) return edge
  return hit.pos
}

function lineEnd(line: BlockLine) {
  return line.start + line.text.length
}
