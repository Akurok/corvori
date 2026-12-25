import type { MessageRecord } from '@/lib/chat'
import type { SegmentGroups } from '@/lib/chat/rows'
import { isTextUIPart } from '@/lib/chat/ui-parts'
import type { writingTarget } from '@/lib/tiptap/writing-target'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { PartAddress } from '@cv/convex/validators/messages'
import { MAX_REWORD_SELECTION_CHARS } from '@cv/core/reword'

import { normalizeSelectionText } from '../message-edit-selection'

export type RewordSelection = {
  draft?: ReturnType<typeof writingTarget>
  body: Element
  rect: DOMRect
  range: Range
  messageId: Id<'messages'>
  version: number
  part: PartAddress
  original: string
  selection: string
  offset: number
}

type CaptureOptions = {
  messageId: string
  record: MessageRecord | undefined
  slices: SegmentGroups[]
  range: Range | undefined
}

const textBody = '[data-quote-part] .chat-markdown'

function bodyAt(node: Node) {
  const element = node instanceof Element ? node : node.parentElement
  return element?.closest(textBody)
}

/** Snapshots the editable text, position, and anchor before menu focus changes. */
export function captureRewordSelection(
  { messageId, record, slices, range }: CaptureOptions,
): RewordSelection | undefined {
  if (!record || !range) return
  const body = bodyAt(range.startContainer)
  if (!body || body !== bodyAt(range.endContainer)) return
  const selection = range.toString().trim()
  if (!selection || selection.length > MAX_REWORD_SELECTION_CHARS) return
  const address = body.closest<HTMLElement>('[data-quote-part]')?.dataset.quotePart
  if (!address) return
  const [segmentIndex, partIndex] = address.split(':').map(Number)
  const part = slices.find((slice) => slice.segmentIndex === segmentIndex)
    ?.parts[partIndex]
  if (!part || !isTextUIPart(part) || part.state === 'streaming') return

  const prefix = range.cloneRange()
  prefix.selectNodeContents(body)
  prefix.setEnd(range.startContainer, range.startOffset)
  return {
    body,
    messageId: messageId as Id<'messages'>,
    version: record.selectedVersion,
    part: { segmentIndex, partIndex },
    selection,
    original: part.text,
    offset: normalizeSelectionText(prefix.toString()).length,
    range,
    rect: range.getBoundingClientRect(),
  }
}
