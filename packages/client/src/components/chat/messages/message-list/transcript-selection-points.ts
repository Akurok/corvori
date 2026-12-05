import { caretFromPoint, type CaretPoint } from '@/lib/caret-from-point'

// dprint-ignore
export const editableOrMenu = 'input, textarea, select, [contenteditable], [data-context-menu]'

const selectableText = '.chat-markdown, pre, .select-text'
const messageRow = '[data-slot="virtualized-item"][data-message-id]'
const transcriptColumn = '.chat-transcript-column'
const headingDivider = '.markdown-heading-divider'
const gutterAvatar = '.chat-message-gutter-avatar'

type MessageBoundary = {
  node: Element
  edge: 'start' | 'end'
}

type BoundaryDistance = MessageBoundary & { distance: number }

export function readOnlyMessageSurface(root: Element, node: Node | null) {
  const element = node instanceof Element ? node : node?.parentElement
  if (!element) return
  const surface = element.closest(selectableText)
  if (!surface || surface === root || !root.contains(surface)) return
  if (element.closest(editableOrMenu) || surface.closest('[inert]')) return
  if (getComputedStyle(element).userSelect !== 'none') return surface
}

function rowHitAtPointer(root: HTMLElement, event: PointerEvent) {
  const target = event.target
  if (!(target instanceof Element) || !root.contains(target)) return
  const column = root.querySelector(transcriptColumn)
  if (!column) return
  const { left, right, width } = column.getBoundingClientRect()
  const inGutter = event.clientX < left || event.clientX > right
  const row = target.closest(messageRow)

  // An avatar can overhang its header and intercept hits beside the body row.
  if (inGutter && (!row || target.closest(gutterAvatar))) {
    const projected = root.ownerDocument
      .elementFromPoint(left + width / 2, event.clientY)
      ?.closest(messageRow)
    if (projected && column.contains(projected)) {
      return { row: projected, target, inGutter }
    }
  }
  if (row) return { row, target, inGutter }
}

function rowSurfaces(row: Element) {
  return [...row.querySelectorAll(selectableText)].filter((surface) => {
    const parentSurface = surface.parentElement?.closest(selectableText)
    if (parentSurface && row.contains(parentSurface)) return false
    if (!readOnlyMessageSurface(row, surface)) return false
    const { width, height } = surface.getBoundingClientRect()
    return width > 0 && height > 0
      && getComputedStyle(surface).visibility === 'visible'
  })
}

function surfaceSpansHeight(surface: Element, y: number) {
  const { top, bottom } = surface.getBoundingClientRect()
  return y >= top && y <= bottom
}

function nearbyBoundary(
  row: Element,
  y: number,
  edge: MessageBoundary['edge'],
  messageId?: string,
): BoundaryDistance | undefined {
  let current: Element | null = row
  while (current?.matches(messageRow)) {
    if (messageId && current.getAttribute('data-message-id') !== messageId) {
      break
    }
    const surfaces = rowSurfaces(current)
    if (edge === 'end') surfaces.reverse()
    for (const node of surfaces) {
      const { top, bottom } = node.getBoundingClientRect()
      const distance = edge === 'start' ? top - y : y - bottom
      if (distance >= 0) return { node, edge, distance }
    }
    current = edge === 'start'
      ? current.nextElementSibling
      : current.previousElementSibling
  }
}

function nearestBoundary(row: Element, y: number, messageId?: string) {
  const before = nearbyBoundary(row, y, 'end', messageId)
  const after = nearbyBoundary(row, y, 'start', messageId)
  if (before && (!after || before.distance <= after.distance)) return before
  return after
}

function closestBoundary(row: Element, y: number): MessageBoundary {
  const messageId = row.getAttribute('data-message-id') ?? undefined
  // Keep in-message controls with their text, then look beyond textless rows.
  return nearestBoundary(row, y, messageId)
    ?? nearestBoundary(row, y)
    ?? { node: row, edge: 'start' }
}

function isBelowLastParagraphLine(surface: Element, y: number) {
  const paragraph = surface.lastElementChild
  if (!paragraph?.matches('p')) return false

  let end: Node = paragraph
  while (end.lastChild) end = end.lastChild
  if (!(end instanceof Text)) return false
  const caret = surface.ownerDocument.createRange()
  caret.setStart(end, end.length)
  caret.collapse(true)
  const { height, bottom } = caret.getBoundingClientRect()
  return height > 0 && y > bottom
}

function markdownGapBoundary(
  surface: Element,
  y: number,
): MessageBoundary | undefined {
  if (!surface.matches('.chat-markdown')) return

  let previous: { node: Element; bottom: number } | undefined
  for (const node of surface.children) {
    const { top, bottom, height } = node.getBoundingClientRect()
    if (height === 0 || node.matches('hr')) continue
    if (y < top) {
      if (!previous) return
      return y - previous.bottom <= top - y
        ? { node: previous.node, edge: 'end' }
        : { node, edge: 'start' }
    }
    const textBottom = node.matches(headingDivider)
      ? bottom - parseFloat(getComputedStyle(node).paddingBottom)
      : bottom
    if (y <= textBottom) return
    previous = { node, bottom: textBottom }
  }
  if (previous) return { node: previous.node, edge: 'end' }
}

function closestTextRect(block: Element, x: number, y: number) {
  const document = block.ownerDocument
  const walker = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
  const range = document.createRange()
  let nearest: DOMRect | undefined
  let distance = Infinity
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    range.selectNodeContents(node)
    for (const rect of range.getClientRects()) {
      if (!rect.width || y < rect.top || y > rect.bottom) continue
      const gap = Math.max(rect.left - x, x - rect.right, 0)
      if (gap >= distance) continue
      nearest = rect
      distance = gap
    }
  }
  return nearest
}

function clippedMarkdownPoint(surface: Element, x: number, y: number) {
  if (!surface.matches('.chat-markdown')) return
  const { left, right } = surface.getBoundingClientRect()
  const { paddingLeft, paddingRight } = getComputedStyle(surface)
  const start = left + parseFloat(paddingLeft)
  const end = right - parseFloat(paddingRight)
  if (x >= start && x <= end) return

  // An overflow clip (such as a collapsible panel) can hide the selection gutter.
  const projectedX = x < start ? start + 0.5 : end - 0.5
  const document = surface.ownerDocument
  const block = [...surface.children].find(node => surfaceSpansHeight(node, y))
  if (!block) return
  const caret = caretFromPoint(document, projectedX, y)
  if (caret && block.contains(caret.node)) return caret

  // Empty space beside a short line can still map to another block.
  const rect = closestTextRect(block, x, y)
  if (!rect) return
  const inset = Math.min(0.5, rect.width / 2)
  const lineX = Math.max(rect.left + inset, Math.min(x, rect.right - inset))
  const linePoint = caretFromPoint(document, lineX, y)
  if (linePoint && block.contains(linePoint.node)) return linePoint
}

type RowHit = NonNullable<ReturnType<typeof rowHitAtPointer>>

function componentPointInRow(hit: RowHit, x: number, y: number) {
  const { row, target, inGutter } = hit
  const hitSurface = readOnlyMessageSurface(row, target)
  // The Markdown wrapper is also the hit target in the gaps between blocks.
  const hitText = hitSurface && hitSurface !== target
  const hitDivider = target.matches('hr') || target.closest(headingDivider)
  if (!inGutter && hitText && !hitDivider) return

  const surfaces = rowSurfaces(row)
  const surface = surfaces.find((surface) => surfaceSpansHeight(surface, y))
  if (!surface) return pointAtBoundary(closestBoundary(row, y))

  // The expanded hit area still covers the leading below the final line.
  const belowText = inGutter && surface === surfaces.at(-1)
    && isBelowLastParagraphLine(surface, y)
  if (belowText) return pointAtBoundary({ node: surface, edge: 'end' })
  const gap = markdownGapBoundary(surface, y)
  if (gap) return pointAtBoundary(gap)
  if (!hitText) return clippedMarkdownPoint(surface, x, y)
}

/** Match blank areas in the transcript to the neighboring text in that message. */
export function componentPointAtPointer(
  root: HTMLElement,
  event: PointerEvent,
) {
  const hit = rowHitAtPointer(root, event)
  if (!hit) return
  return componentPointInRow(hit, event.clientX, event.clientY)
}

function pointAtBoundary({ node, edge }: MessageBoundary): CaretPoint {
  return { node, offset: edge === 'end' ? node.childNodes.length : 0 }
}

/** Resolve a focus point for a drag that started on a non-text component. */
export function messagePointAtPointer(root: HTMLElement, event: PointerEvent) {
  const hit = rowHitAtPointer(root, event)
  if (!hit) return
  const { row } = hit
  return componentPointInRow(hit, event.clientX, event.clientY)
    ?? textPointAtPointer(root, event, row)
    ?? pointAtBoundary(closestBoundary(row, event.clientY))
}

export function textPointAtPointer(
  root: HTMLElement,
  event: PointerEvent,
  row = rowHitAtPointer(root, event)?.row,
) {
  if (!row) return
  const { clientX, clientY } = event
  const caret = caretFromPoint(root.ownerDocument, clientX, clientY)
  const surface = caret && readOnlyMessageSurface(row, caret.node)
  // A blank hit can resolve to a browser caret in a different row.
  if (caret && surface && surfaceSpansHeight(surface, clientY)) {
    return caret
  }
}
