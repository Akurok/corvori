import type { ReplySelection } from '@cv/convex/validators/messages'
import { REPLY_QUOTE_MAX_CHARS, REPLY_SELECTION_MAX_CHARS, REPLY_SELECTION_SEPARATOR } from '@cv/core/reply-quote'

const quoteBlock = '[data-quote-part]'
// dprint-ignore
const messageRow = '[data-slot="message-row"][data-message-id], [data-slot="virtualized-item"][data-message-id]'
const controls = 'button, [aria-hidden="true"], [contenteditable], [inert]'

/** Captures the selected message text before the context menu takes focus. */
export function captureQuoteSelection(
  messageId: string,
  version: number,
): ReplySelection | undefined {
  const selection = document.getSelection()
  if (!selection || selection.isCollapsed || selection.rangeCount !== 1) return

  const range = selection.getRangeAt(0)
  if (!rangeInMessage(range, messageId)) return

  const blocks = blocksInRange(range)
  if (blocks.some((block) => messageIdAt(block) !== messageId)) return

  const excerpts = collectExcerpts(range, blocks)
  return excerpts.length ? { version, excerpts } : undefined
}

function elementAt(node: Node | null) {
  return node instanceof Element ? node : node?.parentElement
}

function messageIdAt(node: Node) {
  return elementAt(node)?.closest<HTMLElement>(messageRow)?.dataset.messageId
}

function rangeInMessage(range: Range, messageId: string) {
  return messageIdAt(range.startContainer) === messageId
    && messageIdAt(range.endContainer) === messageId
}

function blocksInRange(range: Range) {
  const { commonAncestorContainer: ancestor } = range
  const block = elementAt(ancestor)?.closest<HTMLElement>(quoteBlock)
  if (block) return [block]
  if (!(ancestor instanceof Element)) return []

  return [...ancestor.querySelectorAll<HTMLElement>(quoteBlock)].filter(
    (block) => range.intersectsNode(block),
  )
}

function intersectContents(range: Range, node: Node) {
  const result = node.ownerDocument!.createRange()
  result.selectNodeContents(node)
  if (range.compareBoundaryPoints(Range.START_TO_START, result) > 0) {
    result.setStart(range.startContainer, range.startOffset)
  }
  if (range.compareBoundaryPoints(Range.END_TO_END, result) < 0) {
    result.setEnd(range.endContainer, range.endOffset)
  }
  return result
}

function collectExcerpts(range: Range, blocks: HTMLElement[]) {
  const excerpts: ReplySelection['excerpts'] = []
  let length = 0
  for (const block of blocks) {
    const body = block.querySelector('.chat-markdown')
    if (!body || body.closest('[inert]') || !range.intersectsNode(body)) continue

    const text = selectedBodyText(range, body)
    if (!text) continue

    if (excerpts.length) length += REPLY_SELECTION_SEPARATOR.length
    const prefix = text.slice(0, REPLY_SELECTION_MAX_CHARS - length)
      .replace(/[\uD800-\uDBFF]$/, '')
    const [segmentIndex, partIndex] = block.dataset.quotePart!.split(':').map(Number)
    excerpts.push({ part: { segmentIndex, partIndex }, text: prefix })
    length += prefix.length
    if (length > REPLY_QUOTE_MAX_CHARS) break
  }
  return excerpts
}

function selectedBodyText(range: Range, body: Element) {
  const fragment = intersectContents(range, body).cloneContents()
  for (const element of fragment.querySelectorAll(controls)) element.remove()
  for (const br of fragment.querySelectorAll('br')) {
    if (!br.nextSibling?.textContent?.startsWith('\n')) br.replaceWith('\n')
  }
  return fragment.textContent?.trim() ?? ''
}
