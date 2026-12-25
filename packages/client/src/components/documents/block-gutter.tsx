import { GripVerticalIcon } from '@/components/ui/icons'
import type { Editor } from '@tiptap/core'
import { AnimatePresence, motion, useReducedMotion } from 'motion/react'
import { type ReactNode, useLayoutEffect, useRef, useState } from 'react'
import { blockAtPointer, DropMarker, useBlockDrag } from './block-drag'

type Props = { editor: Editor | null; children: ReactNode }
type Handle = { uid: string; top: number }

function trackBlock(
  editor: Editor,
  root: HTMLElement,
  show: (at?: number, y?: number) => void,
  hide: () => void,
) {
  const { view } = editor
  const touch = window.matchMedia('(hover: none), (pointer: coarse)')
  let followSelection = touch.matches
  function followCaret() {
    if (!followSelection) return
    const at = view.state.selection.$head
    show(at.depth ? at.before(1) : at.pos)
  }
  function hover(event: PointerEvent) {
    followSelection = event.pointerType === 'touch' || touch.matches
    if (followSelection) return followCaret()
    if (event.buttons && event.type === 'pointermove') return
    if (event.clientX < view.dom.getBoundingClientRect().left) return
    show(blockAtPointer(editor, event), event.clientY)
  }
  function leave() {
    if (!followSelection) hide()
  }

  followCaret()
  root.addEventListener('pointermove', hover)
  root.addEventListener('pointerdown', hover)
  root.addEventListener('pointerleave', leave)
  editor.on('focus', followCaret)
  editor.on('selectionUpdate', followCaret)
  return () => {
    root.removeEventListener('pointermove', hover)
    root.removeEventListener('pointerdown', hover)
    root.removeEventListener('pointerleave', leave)
    editor.off('focus', followCaret)
    editor.off('selectionUpdate', followCaret)
  }
}

/** Keep one grip beside the hovered block, or the active block on touchscreens. */
export function BlockGutter({ editor, children }: Props) {
  const container = useRef<HTMLDivElement>(null)
  const [handle, setHandle] = useState<Handle>()
  const { source, start, end, drag, leave, top } = useBlockDrag(editor)
  const reduced = useReducedMotion()

  useLayoutEffect(() => {
    if (!editor || editor.isDestroyed) return
    const root = container.current!
    const { view } = editor
    let current: { node: HTMLElement; uid: string } | undefined

    function hide() {
      if (!current || source.current) return
      current = undefined
      setHandle(undefined)
    }

    function measure() {
      if (!current) return
      const { node, uid } = current
      if (!root.contains(node)) {
        return hide()
      }
      const top = node.getBoundingClientRect().top - root.getBoundingClientRect().top
      setHandle(old => old?.uid === uid && old.top === top ? old : { uid, top })
    }

    function show(at?: number, y?: number) {
      if (source.current) return
      if (at === undefined) return hide()
      const uid = view.state.doc.nodeAt(at)?.attrs.uid
      const node = view.nodeDOM(at)
      if (!uid || !(node instanceof HTMLElement)) return hide()
      if (y !== undefined) {
        const rect = node.getBoundingClientRect()
        if (y < rect.top || y > rect.bottom) return hide()
      }
      if (current?.node === node && current.uid === uid) return
      current = { node, uid }
      measure()
    }

    const unsubscribe = trackBlock(editor, root, show, hide)
    const resize = new ResizeObserver(measure)
    resize.observe(root)
    root.addEventListener('dragend', hide)
    return () => {
      root.removeEventListener('dragend', hide)
      resize.disconnect()
      unsubscribe()
    }
  }, [editor, source])

  return (
    <div
      ref={container}
      className='relative -ml-6 pl-6'
      onDragOverCapture={drag}
      onDropCapture={drag}
      onDragLeave={leave}
      onDragEndCapture={end}
    >
      <AnimatePresence>
        {handle && (
          <motion.div
            className='absolute left-0 z-10 flex'
            style={{ top: handle.top + 7 }}
            initial={{ opacity: 0 }}
            animate={{ opacity: 1, pointerEvents: 'auto' }}
            exit={{ opacity: 0, pointerEvents: 'none' }}
            transition={{ duration: reduced ? 0 : 0.13, ease: 'easeOut' }}
          >
            <button
              aria-label='Drag block'
              data-block-handle={handle.uid}
              draggable
              className='text-muted-foreground hover:text-foreground cursor-grab transition-colors'
              onDragStart={event => start(event, handle.uid)}
            >
              <GripVerticalIcon />
            </button>
          </motion.div>
        )}
      </AnimatePresence>
      {children}
      <DropMarker top={top} />
    </div>
  )
}
