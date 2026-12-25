import { APP_ID } from '@cv/core/const'
import type { Editor } from '@tiptap/core'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { type DragEvent, useRef, useState } from 'react'
import { blockRange, placeBlock } from './block-move'
import { positionOf } from './synchronization'

type Pointer = Pick<MouseEvent, 'clientX' | 'clientY'>

export function blockAtPointer(editor: Editor, event: Pointer) {
  const { view } = editor
  const bounds = view.dom.getBoundingClientRect()
  const left = Math.max(bounds.left + 1, event.clientX)
  const hit = view.posAtCoords({ left, top: event.clientY })
  if (!hit) return
  const at = view.state.doc.resolve(hit.pos)
  if (at.depth) return at.before(1)
  if (hit.inside >= 0) return hit.inside
  return at.nodeAfter ? at.pos : at.pos - (at.nodeBefore?.nodeSize ?? 0)
}

function destination(editor: Editor, event: Pointer) {
  const start = blockAtPointer(editor, event)
  if (start === undefined) return
  const block = blockRange(editor.state, start)
  const element = editor.view.nodeDOM(start)
  if (!block || !(element instanceof HTMLElement)) return
  const rect = element.getBoundingClientRect()
  return event.clientY < rect.top + rect.height / 2 ? block.from : block.to
}

/** Place the marker in the gap between rendered blocks, including the review bar. */
function markerTop(editor: Editor, root: HTMLElement, dest: number) {
  const { view } = editor
  const end = dest === editor.state.doc.content.size
  const next = end ? null : view.nodeDOM(dest)
  const after = next instanceof HTMLElement ? next : null
  const before = end ? view.dom.lastElementChild : after?.previousElementSibling
  const bottom = before?.getBoundingClientRect().bottom
  const top = after?.getBoundingClientRect().top
  const offset = root.getBoundingClientRect().top
  if (top === undefined) return bottom === undefined ? undefined : bottom + 10 - offset
  if (bottom === undefined) return top - 10 - offset
  return (top + bottom) / 2 - offset
}

export function useBlockDrag(editor: Editor | null) {
  const source = useRef<{ uid: string; dim?: Animation } | null>(null)
  const [top, setTop] = useState<number>()
  const reduced = useReducedMotion()

  function start(event: DragEvent<HTMLButtonElement>, uid: string) {
    if (!editor?.isEditable) return event.preventDefault()
    const pos = positionOf(editor.state.doc, uid, 0)
    const node = pos !== undefined && editor.view.nodeDOM(pos)
    if (!(node instanceof HTMLElement)) return event.preventDefault()
    event.dataTransfer.effectAllowed = 'move'
    event.dataTransfer.setData(`application/x-${APP_ID}-block`, uid)
    event.dataTransfer.setDragImage(node, 0, Math.min(16, node.offsetHeight / 2))
    // Let the browser snapshot the full paragraph before dimming the original.
    const dim = reduced
      ? undefined
      : node.animate({ opacity: [1, 0.4] }, { duration: 130, fill: 'forwards' })
    source.current = { uid, dim }
  }

  function end() {
    source.current?.dim?.cancel()
    source.current = null
    setTop(undefined)
  }

  // Capture before ProseMirror draws its inline text drop cursor.
  function drag(event: DragEvent<HTMLDivElement>) {
    if (!editor || !source.current) return
    event.preventDefault()
    event.stopPropagation()
    const dest = destination(editor, event)
    if (event.type === 'drop') {
      const start = positionOf(editor.state.doc, source.current.uid, 0)
      const block = start !== undefined && blockRange(editor.state, start)
      end()
      if (block && dest !== undefined) placeBlock(editor, block, dest)
      return
    }

    event.dataTransfer.dropEffect = 'move'
    setTop(dest === undefined ? undefined : markerTop(editor, event.currentTarget, dest))
  }

  function leave(event: DragEvent<HTMLDivElement>) {
    const next = event.relatedTarget
    if (next instanceof Node && event.currentTarget.contains(next)) return
    setTop(undefined)
  }

  return { source, start, end, drag, leave, top }
}

export function DropMarker({ top }: { top?: number }) {
  const reduced = useReducedMotion()
  return (
    <AnimatePresence>
      {top !== undefined && (
        <motion.div
          aria-hidden
          key={top}
          className='bg-primary/45 ring-primary/10 pointer-events-none absolute right-0 left-6 z-10 -mt-0.75 h-1.5 rounded-full ring-4'
          style={{ top }}
          initial={{ opacity: 0 }}
          animate={{ opacity: 1 }}
          exit={{ opacity: 0 }}
          transition={{ duration: reduced ? 0 : 0.13, ease: 'easeOut' }}
        />
      )}
    </AnimatePresence>
  )
}
