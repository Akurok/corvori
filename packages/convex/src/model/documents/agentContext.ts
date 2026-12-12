import { blockId } from '@cv/core/documents'
import type { Doc } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { replaysProcessingMessage } from '../stream/historyBoundary'
import { availableConversationPage, type UserId } from './access'
import { type Head, head, load } from './content'
import { manuscriptText } from './manuscriptText'

type Session = Doc<'sessions'>

export async function audience(ctx: QueryCtx, session: Session, user: UserId) {
  const rootId = session.parent?.sessionId ?? session._id
  const rows = await ctx.db.query('userSessions').withIndex('by_sessionId',
    q => q.eq('sessionId', rootId)).collect()
  if (!rows.some(row => row.userId === user)) error('Session unavailable', 403)
  return rows.map(row => row.userId)
}

/** Recheck the page binding and every participant for both prompts and tool calls. */
export async function conversationPage(ctx: QueryCtx, session: Session, users: UserId[]) {
  if (!session.documentId) return
  const page = await availableConversationPage(ctx, session, users)
  if (!page) error('Document conversation unavailable', 403)
  return page
}

export function readOnly(session: Session, { command }: Doc<'streams'>) {
  return session.mode === 'plan' || 'mode' in command && command.mode === 'plan'
}

/** Describe the saved body even when the page has no headings or child pages. */
export function bodySummary(current: Head) {
  let blockCount = 0
  let wordCount = 0
  let characterCount = 0
  for (const chunk of current.chunks) {
    blockCount += chunk.count
    wordCount += chunk.words
    characterCount += chunk.characters
  }
  return { blockCount, wordCount, characterCount, preview: current.preview }
}

/** Refresh the bounded preview for this turn without loading manuscript chunks. */
export async function activeDocument(
  ctx: QueryCtx,
  session: Session,
  stream: Doc<'streams'>,
) {
  if (!session.documentId || !replaysProcessingMessage(stream.command)) return
  const users = await audience(ctx, session, stream.invokedBy)
  const page = await conversationPage(ctx, session, users)
  if (!page) return
  const current = await head(ctx, page._id)
  return {
    documentId: page._id,
    title: page.title,
    revision: current.revision,
    readOnly: readOnly(session, stream),
    ...bodySummary(current),
  }
}

export type ActiveDocument = NonNullable<Awaited<ReturnType<typeof activeDocument>>>

/** Read whole blocks where possible and resume oversized paragraphs without gaps. */
export async function readSection(ctx: QueryCtx, current: Head, cursor = 0, offset = 0) {
  const blocks = []
  let index = 0
  let remaining = 24000
  for (const chunk of current.chunks) {
    if (index + chunk.count <= cursor) {
      index += chunk.count
      continue
    }
    if (!remaining || blocks.length === 100) return { blocks, next: index }
    for (const block of await load(ctx, [chunk])) {
      const position = index++
      if (position < cursor) continue
      const start = position === cursor ? offset : 0
      const text = manuscriptText(block).slice(start)
      if (blocks.length === 100 || blocks.length && text.length > remaining) {
        return { blocks, next: position }
      }
      const entry = { id: blockId(block), type: block.type }
      if (text.length > remaining) {
        if (/[\uD800-\uDBFF]/.test(text[remaining - 1])) remaining--
        blocks.push({ ...entry, text: text.slice(0, remaining), partial: true })
        return { blocks, next: position, nextOffset: start + remaining }
      }
      blocks.push({ ...entry, text })
      remaining -= text.length
    }
  }
  return { blocks }
}
