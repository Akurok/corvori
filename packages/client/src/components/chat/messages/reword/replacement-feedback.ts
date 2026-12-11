import { trackUntilSettled } from '@/lib/scroll-settle'

import { normalizeSelectionText } from '../message-edit-selection'
import type { useMessageList } from '../message-list/message-list-context'
import type { RewordSelection } from './selection'

type MessageList = ReturnType<typeof useMessageList>

function rangeStartTop(range: Range) {
  return Array.from(range.getClientRects()).find((rect) => rect.width > 0)?.top
}

function rangeAtOffset(body: Element, offset: number, length: number) {
  const range = document.createRange()
  const walker = document.createTreeWalker(body, NodeFilter.SHOW_TEXT)
  const end = offset + length
  let position = 0
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    for (const match of node.textContent!.matchAll(/\S/g)) {
      if (position === offset) range.setStart(node, match.index)
      if (++position === end) {
        range.setEnd(node, match.index + 1)
        return range
      }
    }
  }
}

function locateReplacement(target: RewordSelection, replacement: string) {
  const { body, messageId, part, offset, selection } = target
  const transcript = body.closest('[data-slot="transcript-window"]')
  const address = `${part.segmentIndex}:${part.partIndex}`
  const row = `[data-slot="virtualized-item"][data-message-id="${CSS.escape(messageId)}"]`
  const selector = `${row} [data-quote-part="${address}"] .chat-markdown`
  const original = normalizeSelectionText(body.textContent ?? '')
  const insert = normalizeSelectionText(replacement)
  const end = offset + normalizeSelectionText(selection).length
  const expected = original.slice(0, offset) + insert + original.slice(end)

  return () => {
    const updated = transcript?.querySelector(selector)
    if (!updated || normalizeSelectionText(updated.textContent ?? '') !== expected) return
    return rangeAtOffset(updated, offset, insert.length)
  }
}

function alignRange(range: Range, viewportTop: number) {
  const top = rangeStartTop(range)
  if (top === undefined) return null
  const maxY = document.documentElement.scrollHeight - window.innerHeight
  const position = Math.max(0, Math.min(window.scrollY + top - viewportTop, maxY))
  if (Math.abs(position - window.scrollY) > 1) {
    window.scrollTo({ top: position, behavior: 'instant' })
  }
  return position - window.scrollY
}

/** Holds the viewport until the new Markdown renders, then aligns the changed line. */
export function startRewordFeedback(
  target: RewordSelection,
  replacement: string,
  list: MessageList,
) {
  const locate = locateReplacement(target, replacement)
  const viewportTop = rangeStartTop(target.range)
  const hold = list?.onLayoutChange('top')
  const releasePending = hold && list?.trackPendingLayout?.()
  const checkpoint = list?.scrollCoordinator?.checkpoint()
  const align = hold && viewportTop !== undefined && viewportTop >= 0
    && viewportTop < window.innerHeight - (list?.bottomPadding ?? 0)
  let stopTracking: (() => void) | undefined
  let cancelled = false

  function finish() {
    let range: Range | undefined
    return new Promise<Range | undefined>((resolve) => {
      stopTracking = trackUntilSettled(() => {
        range = locate()
        if (!range) return null
        releasePending?.()
        hold?.()
        if (align && checkpoint?.() !== false) return alignRange(range, viewportTop)
        return 0
      }, { onDone: () => resolve(cancelled ? undefined : range) })
    })
  }

  function cancel() {
    cancelled = true
    stopTracking?.()
    releasePending?.()
    hold?.()
  }

  return { finish, cancel }
}
