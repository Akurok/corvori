import { type RefObject, useLayoutEffect, useState } from 'react'

import { readOnlyMessageSurface } from './message-list/transcript-selection-points'

type Props = {
  range: Range
  root: RefObject<HTMLElement | null>
  layoutVersion: number
  replacesNativeSelection: boolean
}

type Edges = { top: number; right: number; bottom: number; left: number }

const inlinePadding = 3
const blockPadding = 1

/** Paints a rounded surface along each selected run of text. */
export function MessageTextHighlight(
  { range, root, layoutVersion, replacesNativeSelection }: Props,
) {
  const [lines, setLines] = useState<Edges[]>([])

  useLayoutEffect(() => {
    const container = root.current
    if (!container) return
    const ancestor = range.commonAncestorContainer
    const element = ancestor instanceof Element ? ancestor : ancestor.parentElement

    const measure = () => setLines(measureLines(range, container))
    measure()
    const observer = new ResizeObserver(measure)
    observer.observe(container)
    if (element && element !== container) observer.observe(element)
    container.addEventListener('scroll', measure, true)
    return () => {
      observer.disconnect()
      container.removeEventListener('scroll', measure, true)
    }
  }, [range, root, layoutVersion])

  return lines.map(({ top, right, bottom, left }, index) => (
    <div
      key={index}
      data-slot='message-text-highlight'
      data-replaces-native-selection={replacesNativeSelection ? '' : undefined}
      aria-hidden
      className='bg-m3-primary/20 ring-m3-primary/55 pointer-events-none absolute z-[2] rounded-md ring-1'
      style={{
        top: top - blockPadding,
        left: left - inlinePadding,
        width: right - left + inlinePadding * 2,
        height: bottom - top + blockPadding * 2,
      }}
    />
  ))
}

function measureLines(range: Range, container: HTMLElement): Edges[] {
  const origin = container.getBoundingClientRect()
  const ancestor = range.commonAncestorContainer
  if (!container.contains(ancestor)) return []

  const element = ancestor instanceof Element ? ancestor : ancestor.parentElement
  const reader = element?.closest('[data-slot="reasoning-reader"]')
  const clip = reader?.getBoundingClientRect()
  const walker = document.createTreeWalker(ancestor, NodeFilter.SHOW_TEXT)
  const fragment = range.cloneRange()
  const fragments: Edges[] = []
  let node = ancestor instanceof Text ? ancestor : walker.nextNode()
  for (; node; node = walker.nextNode()) {
    if (!range.intersectsNode(node)) continue
    if (!readOnlyMessageSurface(container, node)) continue
    if (node.parentElement?.closest('button, [aria-hidden="true"]')) continue
    const start = node === range.startContainer ? range.startOffset : 0
    const end = node === range.endContainer ? range.endOffset : node.textContent!.length
    fragment.setStart(node, start)
    fragment.setEnd(node, end)
    for (const rect of fragment.getClientRects()) {
      if (!rect.width || !rect.height) continue
      const top = Math.max(rect.top, clip?.top ?? rect.top)
      const bottom = Math.min(rect.bottom, clip?.bottom ?? rect.bottom)
      if (bottom <= top) continue
      fragments.push({
        top: top - origin.top,
        right: rect.right - origin.left,
        bottom: bottom - origin.top,
        left: rect.left - origin.left,
      })
    }
  }
  return joinInlineFragments(fragments)
}

/** Joins adjacent inline fragments on each visual line before padding. */
export function joinInlineFragments(
  fragments: Edges[],
  maxGap = inlinePadding * 2,
) {
  const lines: Edges[] = []
  // A wrapped inline span can report rectangles on several lines at once.
  for (const fragment of fragments.sort((a, b) => a.left - b.left)) {
    const line = lines.find((line) => touchesOnSameLine(line, fragment, maxGap))
    if (!line) {
      lines.push(fragment)
      continue
    }

    line.right = Math.max(line.right, fragment.right)
    line.top = Math.min(line.top, fragment.top)
    line.bottom = Math.max(line.bottom, fragment.bottom)
  }
  return lines
}

function touchesOnSameLine(line: Edges, fragment: Edges, maxGap: number) {
  const overlap = Math.min(line.bottom, fragment.bottom)
    - Math.max(line.top, fragment.top)
  const height = Math.min(line.bottom - line.top, fragment.bottom - fragment.top)
  return overlap >= height / 2 && fragment.left - line.right <= maxGap
}
