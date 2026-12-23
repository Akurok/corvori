import { readTextCaretRect } from '@/lib/tiptap/caret-rect'
import { isHtmlPreviewBlock } from '@/lib/tiptap/decorations/html'
import { isMathPreviewBlock } from '@/lib/tiptap/decorations/math'
import { Extension } from '@tiptap/core'
import type { ResolvedPos } from '@tiptap/pm/model'
import { Plugin, Selection, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

type Direction = -1 | 1

const graphemes = new Intl.Segmenter(undefined, { granularity: 'grapheme' })

/** Crosses block boundaries the browser cannot reliably hit-test. */
export const BlockNavigation = Extension.create({
  name: 'blockNavigation',
  priority: 175,

  addProseMirrorPlugins() {
    let goalX: number | undefined
    const resetGoal = () => {
      goalX = undefined
      return false
    }

    return [new Plugin({
      props: {
        handleDOMEvents: { mousedown: resetGoal, blur: resetGoal },
        handleKeyDown(view, event) {
          const direction = verticalDirection(event)
          const { selection } = view.state
          if (!direction || view.composing) return resetGoal()
          if (
            !(selection instanceof TextSelection) || !selection.empty
            || !selection.$head.parent.isTextblock
          ) {
            return resetGoal()
          }

          const { $head } = selection
          goalX ??= (readTextCaretRect(view) ?? view.coordsAtPos($head.pos)).left
          if (!atVerticalEdge(view, $head, direction)) {
            return !!$head.parent.type.spec.code
              && moveWithinCode(view, $head, direction, goalX)
          }
          return moveAcrossBoundary(view, $head, direction, goalX)
        },
      },
    })]
  },
})

function verticalDirection(event: KeyboardEvent): Direction | undefined {
  if (
    event.shiftKey || event.altKey || event.ctrlKey || event.metaKey || event.isComposing
  ) {
    return
  }
  if (event.key === 'ArrowUp') return -1
  if (event.key === 'ArrowDown') return 1
}

function atVerticalEdge(view: EditorView, head: ResolvedPos, direction: Direction) {
  if (head.parent.type.spec.code) {
    const text = head.parent.textContent
    // `pre` scrolls horizontally, so the first and last logical lines are edges.
    return direction < 0
      ? !text.slice(0, head.parentOffset).includes('\n')
      : !text.slice(head.parentOffset).includes('\n')
  }
  if (head.parentOffset === (direction < 0 ? 0 : head.parent.content.size)) return true
  return view.endOfTextblock(direction < 0 ? 'up' : 'down')
}

function moveAcrossBoundary(
  view: EditorView,
  head: ResolvedPos,
  direction: Direction,
  x: number,
) {
  const { state } = view
  const boundary = direction < 0 ? head.before() : head.after()
  const next = Selection.findFrom(state.doc.resolve(boundary), direction, true)
  if (!(next instanceof TextSelection)) return exitDocumentBlock(view, head, direction)

  const preview = isPreview(view, next.$head)
  const crossesCode = head.parent.type.spec.code || next.$head.parent.type.spec.code
  if (!crossesCode && !preview && !isPreview(view, head)) {
    if (!needsProseMove(view, head, next.$head, x)) return false
  }

  const pos = preview ? next.head : positionOnEntryLine(view, next.$head, direction, x)
  moveCaret(view, pos)
  return true
}

function moveWithinCode(
  view: EditorView,
  head: ResolvedPos,
  direction: Direction,
  x: number,
) {
  const { parentOffset } = head
  const text = head.parent.textContent
  const separator = direction > 0
    ? text.indexOf('\n', parentOffset)
    : text.slice(0, parentOffset).lastIndexOf('\n')
  const lineStart = direction > 0
    ? separator + 1
    : text.slice(0, separator).lastIndexOf('\n') + 1
  const end = text.indexOf('\n', lineStart)
  const from = head.start() + lineStart
  const to = end < 0 ? head.end() : head.start() + end
  moveCaret(view, positionOnCodeLine(view, from, to, x))
  return true
}

function moveCaret(view: EditorView, pos: number) {
  const { tr, doc } = view.state
  view.dispatch(tr.setSelection(TextSelection.create(doc, pos)).scrollIntoView())
}

/** Leave soft-wrap affinity to the browser unless a blank line lost the column. */
function needsProseMove(view: EditorView, head: ResolvedPos, entry: ResolvedPos, x: number) {
  if (head.parent.type.name !== 'paragraph' || head.parent.content.size) return false
  if (Math.abs(view.coordsAtPos(head.pos).left - x) >= 1) return true

  // ProseMirror can undo a native move to the document start just after focus.
  if (entry.before() !== 0) return false
  return view.coordsAtPos(entry.start()).bottom > view.coordsAtPos(entry.end(), -1).top
}

function isPreview(view: EditorView, pos: ResolvedPos) {
  return isHtmlPreviewBlock(view.state, pos.before())
    || isMathPreviewBlock(view.state, pos.before())
}

function positionOnEntryLine(
  view: EditorView,
  entry: ResolvedPos,
  direction: Direction,
  x: number,
): number {
  if (!entry.parent.type.spec.code) {
    const hit = hitOnLine(view, entry.pos, direction, x)
    if (hit && view.state.doc.resolve(hit.pos).sameParent(entry)) return hit.pos
    return closestCaretOnEntryLine(view, entry, direction, x)
  }

  const text = entry.parent.textContent
  const from = direction === 1
    ? entry.start()
    : entry.start() + text.lastIndexOf('\n') + 1
  const newline = text.indexOf('\n')
  const to = direction === 1 && newline >= 0 ? from + newline : entry.end()
  return positionOnCodeLine(view, from, to, x)
}

/** Measures caret stops when clipping or an overlay prevents hit testing. */
function closestCaretOnEntryLine(
  view: EditorView,
  entry: ResolvedPos,
  direction: Direction,
  x: number,
) {
  const { top, bottom } = view.coordsAtPos(entry.pos, direction)
  const y = (top + bottom) / 2
  const { parent } = entry
  // Give inline atoms one character so the offsets match the document.
  const text = parent.textBetween(0, parent.content.size, '', '\uFFFC')
  const segments = graphemes.segment(text)
  const start = entry.start()
  let pos = entry.pos
  let closest = pos
  let distance = Infinity
  for (;;) {
    const caret = caretOnRow(view, pos, direction, y)
    if (!caret) return closest
    const dx = Math.abs(x - caret.left)
    if (dx < distance) {
      closest = pos
      distance = dx
    }
    if (dx === 0) return pos

    const offset = pos - start
    const segment = segments.containing(direction > 0 ? offset : offset - 1)
    if (!segment) return closest
    pos = start + segment.index + (direction > 0 ? segment.segment.length : 0)
  }
}

/** Checks both sides of a position, which may sit on a soft wrap. */
function caretOnRow(view: EditorView, pos: number, direction: Direction, y: number) {
  const rect = view.coordsAtPos(pos, direction)
  if (rect.top <= y && y <= rect.bottom) return rect
  const otherSide = view.coordsAtPos(pos, -direction)
  if (otherSide.top <= y && y <= otherSide.bottom) return otherSide
}

function positionOnCodeLine(view: EditorView, from: number, to: number, x: number) {
  const hit = hitOnLine(view, from, 1, x)
  if (hit && hit.pos >= from && hit.pos <= to) return hit.pos
  return x < view.coordsAtPos(from, 1).left ? from : to
}

function hitOnLine(view: EditorView, pos: number, side: Direction, x: number) {
  const edge = view.coordsAtPos(pos, side)
  return view.posAtCoords({ left: x, top: (edge.top + edge.bottom) / 2 })
}

function exitDocumentBlock(view: EditorView, head: ResolvedPos, direction: Direction) {
  const { state } = view
  const outer = head.node(1)
  const code = !!head.parent.type.spec.code
  const canExit = code
    || (direction > 0 && ['blockquote', 'table'].includes(outer.type.name))
  if (!canExit) return false

  const pos = direction < 0 ? head.before(1) : head.after(1)
  const index = direction < 0 ? 0 : state.doc.childCount
  const paragraph = state.schema.nodes.paragraph
  if (!paragraph || !state.doc.canReplaceWith(index, index, paragraph)) return false

  const tr = state.tr.insert(pos, paragraph.create())
  view.dispatch(tr.setSelection(TextSelection.create(tr.doc, pos + 1)).scrollIntoView())
  return true
}
