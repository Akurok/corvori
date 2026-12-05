import { Extension } from '@tiptap/core'
import { Plugin, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

/** Paints a text-height caret where native hard-break caret heights vary. */
export const ProseCaret = Extension.create({
  name: 'proseCaret',

  addProseMirrorPlugins() {
    return [new Plugin({ view: trackCaret })]
  },
})

const caretAttribute = 'data-prose-caret'
const caretX = '--prose-caret-x'
const caretY = '--prose-caret-y'
const caretHeight = '--prose-caret-height'

function trackCaret(view: EditorView) {
  const { dom } = view
  const document = dom.ownerDocument
  const window = document.defaultView!
  const events = new AbortController()
  const options = { signal: events.signal }
  const resize = typeof ResizeObserver === 'undefined'
    ? undefined
    : new ResizeObserver(schedule)
  let frame: number | undefined
  let composing = false

  function schedule() {
    if (frame !== undefined || !view.hasFocus()) return
    frame = window.requestAnimationFrame(() => {
      frame = undefined
      paintCaret(view, composing)
    })
  }

  dom.addEventListener('focus', schedule, options)
  dom.addEventListener('blur', () => dom.removeAttribute(caretAttribute), options)
  dom.addEventListener('compositionstart', () => {
    composing = true
    dom.removeAttribute(caretAttribute)
  }, options)
  dom.addEventListener('compositionend', () => {
    composing = false
    schedule()
  }, options)
  dom.addEventListener('scroll', schedule, {
    ...options,
    capture: true,
    passive: true,
  })
  document.addEventListener('selectionchange', schedule, options)
  resize?.observe(dom)
  return {
    update: schedule,
    destroy() {
      events.abort()
      resize?.disconnect()
      if (frame !== undefined) window.cancelAnimationFrame(frame)
      dom.removeAttribute(caretAttribute)
      for (const property of [caretX, caretY, caretHeight]) {
        dom.style.removeProperty(property)
      }
    },
  }
}

function caretRect(view: EditorView, composing: boolean) {
  const { state } = view
  const selection = state.selection
  if (composing) return

  const { parent } = selection.$head
  if (parent.type.name !== 'paragraph') return
  const hardBreak = state.schema.nodes.hardBreak
  if (!parent.content.content.some(node => node.type === hardBreak)) return

  return readTextCaretRect(view)
}

/** Reads the geometry shared by caret painting and caret scrolling. */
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

function paintCaret(view: EditorView, composing: boolean) {
  const { dom } = view
  const rect = caretRect(view, composing)
  if (!rect || rect.bottom <= rect.top) {
    dom.removeAttribute(caretAttribute)
    return
  }

  const origin = dom.getBoundingClientRect()
  const scale = dom.currentCSSZoom || 1
  const x = (rect.left - origin.left) / scale + dom.scrollLeft - dom.clientLeft
  const y = (rect.top - origin.top) / scale + dom.scrollTop - dom.clientTop
  const height = (rect.bottom - rect.top) / scale
  dom.style.setProperty(caretX, `${x}px`)
  dom.style.setProperty(caretY, `${y}px`)
  dom.style.setProperty(caretHeight, `${height}px`)
  dom.toggleAttribute(caretAttribute, true)
}
