import { chunkWindow } from '@cv/core/documents'
import type { Editor } from '@tiptap/core'
import { type RefObject, useCallback, useEffect, useState } from 'react'
import type { Details } from './types'

type Options = {
  chunks: Details['chunks']
  editor: Editor | null
  scroll: RefObject<HTMLDivElement | null>
  dirty: RefObject<boolean>
  pinned: boolean
}

/** Keep the rendered range stable until its replacement arrives from the server. */
export function useManuscriptWindow({ chunks, editor, scroll, dirty, pinned }: Options) {
  const [range, setRange] = useState({ start: 0, end: Math.min(chunks.length, 2) })
  const [active, setActive] = useState(range)
  const [heights, measure] = useState(() => new Map<string, number>())
  const locate = useCallback(
    (index: number) => setRange(prev =>
      prev.start <= index && prev.end > index
        ? prev
        : { start: Math.max(0, index - 1), end: Math.min(chunks.length, index + 2) }
    ),
    [chunks.length],
  )
  const loadAll = useCallback(
    () =>
      setRange(prev =>
        prev.start === 0 && prev.end === chunks.length
          ? prev
          : { start: 0, end: chunks.length }
      ),
    [chunks.length],
  )
  const sizes = chunks.map(chunk =>
    heights.get(chunk.parts[0])
      ?? Math.max(50, chunk.count * 45 + chunk.characters * 0.36)
  )
  const sum = (start: number, end: number) =>
    sizes.slice(start, end).reduce((a, b) => a + b, 0)
  const top = sum(0, active.start)
  const bottom = sum(active.end, sizes.length)

  useEffect(() => {
    const root = scroll.current
    if (!editor || !root || pinned) return
    function slide() {
      if (
        !root || !editor || editor.isDestroyed || dirty.current || editor.view.composing
      ) return
      const elements = editor.view.dom.children
      const measured = new Map(heights)
      let offset = 0
      for (const chunk of chunks.slice(active.start, active.end)) {
        const first = elements[offset] as HTMLElement
        const last = elements[offset + chunk.count - 1] as HTMLElement
        if (first && last) {
          measured.set(chunk.parts[0],
            last.offsetTop + last.offsetHeight - first.offsetTop + 18)
        }
        offset += chunk.count
      }
      const currentSizes = chunks.map((chunk, i) =>
        measured.get(chunk.parts[0]) ?? sizes[i]
      )
      const next = chunkWindow(currentSizes, root.scrollTop, root.clientHeight)
      if (!editor.state.selection.empty) {
        next.start = Math.min(active.start, next.start)
        next.end = Math.max(active.end, next.end)
      }
      if (next.start !== active.start || next.end !== active.end) {
        measure(measured)
        setRange(next)
      }
    }
    root.addEventListener('scroll', slide)
    return () => root.removeEventListener('scroll', slide)
  }, [chunks, scroll, active, editor, sizes, pinned, dirty, heights])

  return { range, setRange, active, setActive, top, bottom, locate, loadAll }
}
