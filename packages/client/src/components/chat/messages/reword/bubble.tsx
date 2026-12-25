import { SparklesIcon } from '@/components/ui/icons'
import { type Editor } from '@tiptap/core'
import { createContext, useEffect, useEffectEvent, useState } from 'react'
import { createPortal } from 'react-dom'

import { SelectionBubble } from '../editor/menu/selection-bubble'
import type { RewordSelection } from './selection'

export const DraftReword = createContext<((editor: Editor) => void) | undefined>(
  undefined,
)

export function RewordButton({ onClick }: { onClick: () => void }) {
  return (
    <button
      type='button'
      className='text-m3-primary hover:bg-m3-surface-container-high flex items-center gap-1 rounded-full px-2 py-1 text-sm'
      onMouseDown={event => event.preventDefault()}
      onClick={onClick}
    >
      <SparklesIcon className='size-4' /> Reword
    </button>
  )
}

type Props = {
  scope: string
  capture: (range: Range) => RewordSelection | undefined
  open: (target: RewordSelection) => void
}

export function MessageRewordBubble({ scope, capture, open }: Props) {
  const [target, setTarget] = useState<RewordSelection>()
  const snapshot = useEffectEvent(capture)
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout>
    const hide = () => {
      clearTimeout(timer)
      setTarget(undefined)
    }
    function select() {
      hide()
      const selection = document.getSelection()
      if (!selection?.rangeCount || selection.isCollapsed) return
      const range = selection.getRangeAt(0)
      if (!document.getElementById(scope)?.contains(range.commonAncestorContainer)) return
      timer = setTimeout(() => setTarget(snapshot(range.cloneRange())), 180)
    }
    document.addEventListener('selectionchange', select)
    document.addEventListener('contextmenu', hide, true)
    window.addEventListener('scroll', hide, true)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('selectionchange', select)
      document.removeEventListener('contextmenu', hide, true)
      window.removeEventListener('scroll', hide, true)
    }
  }, [scope])
  if (!target) return null
  return createPortal(
    <SelectionBubble
      rect={target.rect}
      className='bg-m3-surface-container rounded-full border p-1 shadow-lg'
    >
      <RewordButton onClick={() => open(target)} />
    </SelectionBubble>,
    document.body,
  )
}
