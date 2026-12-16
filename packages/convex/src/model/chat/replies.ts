import { attachmentReplyCount, attachmentReplyLabel, clipReplyQuote, MAX_REPLY_REFERENCES, quotableText, REPLY_SELECTION_MAX_CHARS, replyQuotesFor, replySelectionText } from '@cv/core/reply-quote'
import { markdownPlainText } from '@cv/core/utils/markdown-preview'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthQueryCtx } from '../../functions'
import type { PartAddress, ReplyQuote, ReplySelection, SendMessageArgs } from '../../validators/messages'
import { getSegmentRow, invalidateCompletedHistory, listSelectedSegments, queryMessageSegments } from '../messageContents'
import { hasMessageScript } from '../messages'
import { modelSegmentParts } from '../promptEvaluation/messageParts'
import { getAccess } from '../session/memberships'
import { replaceReplyQuotes } from './quoteLinks'

/** Resolves all references before the message is written. */
export async function resolveReplyQuotes(ctx: QueryCtx, args: SendMessageArgs) {
  const { sessionId, replyReferences, replyToId, replyToPart, replyToSelection } = args
  if (replyReferences) {
    if (replyToId || replyToPart || replyToSelection) {
      error('Conflicting reply references')
    }
    if (replyReferences.length > MAX_REPLY_REFERENCES) {
      error(`A message can reference up to ${MAX_REPLY_REFERENCES} replies or quotes`)
    }
    return Promise.all(
      replyReferences.map(({ messageId, part, selection }) =>
        quoteMessage(ctx, sessionId, messageId, part, selection)
      ),
    )
  }
  if (replyToSelection && !replyToId) error('Missing quoted message')
  return replyToId
    ? [await quoteMessage(ctx, sessionId, replyToId, replyToPart, replyToSelection)]
    : []
}

/** Finds the first file in the original message, even outside the transcript window. */
export async function getReplyAttachment(
  ctx: AuthQueryCtx,
  { messageId }: { messageId: Id<'messages'> },
) {
  const message = await ctx.db.get(messageId)
  if (!message || message.hidden || message.type) return null
  if (message.status === 'processing') return null

  const access = await getAccess(ctx, message.sessionId, ctx.userId)
  if (!access) return null

  const segments = queryMessageSegments(ctx, messageId, message.selectedVersion)
  for await (const segment of segments) {
    for (const part of segment.parts) {
      const file = replyFilePart(part)
      if (file) return file
    }
  }
  return null
}

function replyFilePart(part: unknown) {
  if (typeof part !== 'object' || part === null) return
  const { type, url, mediaType, filename, attachmentId } = part as Record<string, unknown>
  if (type !== 'file' || typeof url !== 'string') return

  return {
    type: 'file' as const,
    url,
    mediaType: typeof mediaType === 'string' ? mediaType : 'application/octet-stream',
    ...(typeof filename === 'string' && { filename }),
    ...(typeof attachmentId === 'string' && { attachmentId }),
  }
}

/** Snapshots the message a reply quotes, rejecting ones that can't be quoted. */
export async function quoteMessage(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  messageId: Id<'messages'>,
  part?: PartAddress,
  selection?: ReplySelection,
): Promise<ReplyQuote> {
  const message = await ctx.db.get(messageId)
  if (!message || message.sessionId !== sessionId) {
    error('Quoted message not found', 404)
  }

  // Notes, notices and other typed rows aren't part of the conversation
  const isConversationMessage = !message.type && !message.hidden
  if (!isConversationMessage) error('This message cannot be quoted')
  if (message.status === 'processing') error('Message is being processed', 409)

  if (selection && part) error('Conflicting quoted text targets')
  const excerpt = await resolveExcerpt(ctx, message, part, selection)
  const text = clipReplyQuote(excerpt.text)
  return {
    target: {
      id: message._id,
      creationTime: message._creationTime,
      ...(excerpt.part && { part: excerpt.part }),
    },
    sender: message.sender,
    senderName: message.senderName,
    text,
    ...(selection && { plainText: true }),
    ...(hasMessageScript(text) && { rendered: true }),
  }
}

async function resolveExcerpt(
  ctx: QueryCtx,
  message: Doc<'messages'>,
  part: PartAddress | undefined,
  selection: ReplySelection | undefined,
) {
  if (selection) {
    const text = await quotedSelection(ctx, message, selection)
    return { text, part: selection.excerpts[0].part }
  }
  if (!part) return { text: await quotedText(ctx, message) }
  if (!isPartAddress(part)) error('Invalid quoted text block')
  const segment = await readQuotedSegment(ctx, message, part.segmentIndex)
  return { text: quotedPartText(segment, part.partIndex), part }
}

async function readQuotedSegment(
  ctx: QueryCtx,
  message: Doc<'messages'>,
  segmentIndex: number,
) {
  const segment = await getSegmentRow(
    ctx,
    message._id,
    message.selectedVersion,
    segmentIndex,
  )
  if (segment) {
    const safe = await modelSegmentParts(ctx, segment)
    return { parts: segment.parts, safe }
  }
}

type QuotedSegment = Awaited<ReturnType<typeof readQuotedSegment>>

/** Reads the selected text block without falling back to a different block. */
function quotedPartText(segment: QuotedSegment, partIndex: number) {
  const part = segment?.parts[partIndex]
  const text = segment?.safe.includes(part) ? quotableText([part], false) : ''
  if (!text) error('Quoted text block not found', 404)
  return text
}

/** Verifies that each excerpt comes from a settled, model-safe text block. */
async function quotedSelection(
  ctx: QueryCtx,
  message: Doc<'messages'>,
  { version, excerpts }: ReplySelection,
) {
  if (version !== message.selectedVersion) error('Quoted message changed', 409)
  const text = replySelectionText(excerpts)
  if (!text || text.length > REPLY_SELECTION_MAX_CHARS) {
    error('Invalid quoted selection')
  }

  let previous: PartAddress | undefined
  let segment: QuotedSegment
  for (const excerpt of excerpts) {
    const { part } = excerpt
    if (!isPartAddress(part) || !follows(part, previous)) {
      error('Invalid quoted selection')
    }
    if (part.segmentIndex !== previous?.segmentIndex) {
      segment = await readQuotedSegment(ctx, message, part.segmentIndex)
    }
    const source = quotedPartText(segment, part.partIndex)
    if (!matchesSelectedText(source, excerpt.text)) error('Quoted text changed', 409)
    previous = part
  }
  return text
}

function isPartAddress({ segmentIndex, partIndex }: PartAddress) {
  return [segmentIndex, partIndex].every((index) =>
    Number.isSafeInteger(index) && index >= 0
  )
}

function follows(part: PartAddress, previous: PartAddress | undefined) {
  if (!previous) return true
  if (part.segmentIndex !== previous.segmentIndex) {
    return part.segmentIndex > previous.segmentIndex
  }
  return part.partIndex > previous.partIndex
}

function normalizeText(text: string) {
  return text.trim().replace(/\s+/g, ' ')
}

function matchesSelectedText(source: string, text: string) {
  const excerpt = normalizeText(text)
  return Boolean(excerpt) && (
    normalizeText(source).includes(excerpt)
    || normalizeText(markdownPlainText(source)).includes(excerpt)
  )
}

/** Detaches replies from a deleted message and drops their copy of its text. */
export async function forgetQuotedMessage(
  ctx: MutationCtx,
  messageId: Id<'messages'>,
) {
  const [legacy, links] = await Promise.all([
    ctx.db.query('messages')
      .withIndex('by_replyTarget', (q) => q.eq('replyTo.target.id', messageId))
      .collect(),
    ctx.db.query('messageQuoteLinks')
      .withIndex('by_sourceId', (q) => q.eq('sourceId', messageId))
      .collect(),
  ])
  const replyIds = new Set(links.map((link) => link.messageId))
  const replies = await Promise.all([...replyIds].map((id) => ctx.db.get(id)))
  for (const reply of [...legacy, ...replies]) {
    if (!reply) continue
    const quotes = replyQuotesFor(reply).map((quote) => detachQuote(quote, messageId))
    await replaceReplyQuotes(ctx, reply, quotes)
    await invalidateCompletedHistory(ctx, reply)
  }
}

function detachQuote(quote: ReplyQuote, messageId: Id<'messages'>): ReplyQuote {
  if (quote.target?.id !== messageId) return quote
  return { sender: quote.sender, senderName: quote.senderName, text: '' }
}

/** Points a copied reply at the copy of its quoted message, when there is one. */
export async function remapReplyQuote(
  ctx: QueryCtx,
  quote: ReplyQuote,
  copiedIds: Map<Id<'messages'>, Id<'messages'>>,
): Promise<ReplyQuote> {
  const { target, ...detached } = quote
  const copyId = target && copiedIds.get(target.id)
  const copy = copyId && (await ctx.db.get(copyId))
  if (!copy) return detached

  const part = target?.part && (await remapQuotedPart(ctx, target.id, copy, target.part))
  return {
    ...detached,
    target: {
      id: copy._id,
      creationTime: copy._creationTime,
      ...(part && { part }),
    },
  }
}

/** Keeps the same part when duplication packs it into different segments. */
async function remapQuotedPart(
  ctx: QueryCtx,
  originalId: Id<'messages'>,
  copy: Doc<'messages'>,
  address: PartAddress,
): Promise<PartAddress | undefined> {
  const original = await ctx.db.get(originalId)
  if (!original) return undefined
  const segments = await listSelectedSegments(ctx, original)
  const partIndex = flattenedPartIndex(segments, address)
  if (partIndex === undefined) return undefined
  return partAddressAt(await listSelectedSegments(ctx, copy), partIndex)
}

type SegmentParts = Pick<Doc<'messageContents'>, 'segmentIndex' | 'parts'>

/** Converts a saved address to an index in an archive's flat list of parts. */
export function flattenedPartIndex(segments: SegmentParts[], address: PartAddress) {
  if (!isPartAddress(address)) return undefined
  const index = segments.findIndex(
    (row) => row.segmentIndex === address.segmentIndex,
  )
  if (index < 0) return undefined
  if (address.partIndex >= segments[index].parts.length) return undefined
  return segments.slice(0, index)
    .reduce((count, row) => count + row.parts.length, address.partIndex)
}

/** Restores a flat part index after content has been split into segments. */
export function partAddressAt(segments: SegmentParts[], partIndex: number) {
  if (!Number.isSafeInteger(partIndex) || partIndex < 0) return undefined
  for (const segment of segments) {
    if (partIndex < segment.parts.length) {
      return { segmentIndex: segment.segmentIndex, partIndex }
    }
    partIndex -= segment.parts.length
  }
}

/** Reads the first quotable text or labels an attachment-only message. */
async function quotedText(ctx: QueryCtx, message: Doc<'messages'>) {
  const answerLast = message.role === 'assistant'
  const segments = queryMessageSegments(
    ctx,
    message._id,
    message.selectedVersion,
  ).order(answerLast ? 'desc' : 'asc')

  const partsBySegment: unknown[][] = []
  for await (const segment of segments) {
    const text = quotableText(await modelSegmentParts(ctx, segment), answerLast)
    if (text) return text
    partsBySegment.push(segment.parts)
  }
  return attachmentReplyLabel(attachmentReplyCount(partsBySegment))
}
