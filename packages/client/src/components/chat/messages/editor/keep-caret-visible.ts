import { readTextCaretRect } from '@/lib/tiptap/decorations/prose-caret'
import { Extension } from '@tiptap/core'
import { Plugin } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'

const CARET_MARGIN = 8

/** Reveals the message caret above the bottom overlays after an edit. */
export const KeepCaretVisible = Extension.create({
  name: 'keepCaretVisible',

  addProseMirrorPlugins() {
    return [new Plugin({ view: trackEdits })]
  },
})

function trackEdits(view: EditorView) {
  const { dom } = view
  const window = dom.ownerDocument.defaultView!
  let frame: number | undefined
  const retryAfterResize = waitForTranscriptResize(dom, schedule)

  function schedule() {
    if (frame !== undefined || !view.hasFocus()) return
    frame = window.requestAnimationFrame(() => {
      frame = undefined
      if (revealCaret(view, window)) retryAfterResize.observe()
      else retryAfterResize.disconnect()
    })
  }

  const stop = retryAfterResize.disconnect
  dom.addEventListener('focus', schedule)
  dom.addEventListener('blur', stop)
  dom.addEventListener('compositionend', schedule)
  return {
    update(view: EditorView, previous: EditorView['state']) {
      const { doc, selection } = view.state
      if (doc !== previous.doc || !selection.eq(previous.selection)) schedule()
    },
    destroy() {
      stop()
      dom.removeEventListener('focus', schedule)
      dom.removeEventListener('blur', stop)
      dom.removeEventListener('compositionend', schedule)
      if (frame !== undefined) window.cancelAnimationFrame(frame)
    },
  }
}

/** A large insert can outgrow the last committed transcript measurement. */
function waitForTranscriptResize(dom: HTMLElement, onResize: () => void) {
  let transcript: Element | null = null
  let height = 0
  const observer = new ResizeObserver(() => {
    if (transcript?.clientHeight === height) return
    observer.disconnect()
    onResize()
  })

  return {
    observe() {
      transcript = dom.closest('[data-slot="transcript-window"]')
      if (!transcript) return
      height = transcript.clientHeight
      observer.observe(transcript)
    },
    disconnect: () => observer.disconnect(),
  }
}

/** Returns whether the scroll stopped before the caret cleared the overlays. */
function revealCaret(view: EditorView, window: Window) {
  const caret = readTextCaretRect(view)
  if (!caret) return false

  const layout = view.dom.closest('[data-slot="chat-layout"]')
  if (!layout) return false
  const fade = layout.querySelector('[data-slot="chat-bottom-fade"]')
  const toolbar = layout.querySelector('[data-slot="chat-toolbar"]')
  const boundary = Math.min(
    fade?.getBoundingClientRect().top ?? Infinity,
    toolbar?.getBoundingClientRect().top ?? Infinity,
  )
  const overflow = caret.bottom - boundary
  if (overflow <= 0) return false

  const before = window.scrollY
  window.scrollBy({
    top: Math.ceil(overflow + CARET_MARGIN),
    behavior: 'instant',
  })
  return window.scrollY - before < overflow - 1
}
