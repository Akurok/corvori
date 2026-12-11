import { replyQuoteFields } from '@cv/core/reply-quote'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import type { ReplyQuote } from '../../validators/messages'

type QuoteOwner = Pick<Doc<'messages'>, '_id' | 'sessionId' | 'replyQuotes'>

/** Indexes sources and authors of quotes stored in the array field. */
export async function insertQuoteLinks(ctx: MutationCtx, message: QuoteOwner) {
  const seen = new Set<string>()
  for (const { sender, target } of message.replyQuotes ?? []) {
    const key = JSON.stringify([sender.type, sender.id, target?.id])
    if (seen.has(key)) continue
    seen.add(key)
    await ctx.db.insert('messageQuoteLinks', {
      messageId: message._id,
      sessionId: message.sessionId,
      sourceId: target?.id,
      sender,
    })
  }
}

export async function removeQuoteLinks(ctx: MutationCtx, messageId: Id<'messages'>) {
  const links = ctx.db.query('messageQuoteLinks')
    .withIndex('by_messageId', (q) => q.eq('messageId', messageId))
  for await (const link of links) await ctx.db.delete(link._id)
}

/** Updates quote snapshots and their reverse links in the same mutation. */
export async function replaceReplyQuotes(
  ctx: MutationCtx,
  message: QuoteOwner,
  quotes: ReplyQuote[],
) {
  const fields = replyQuoteFields(quotes)
  if (message.replyQuotes) await removeQuoteLinks(ctx, message._id)
  await ctx.db.patch(message._id, fields)
  if (fields.replyQuotes) await insertQuoteLinks(ctx, { ...message, ...fields })
}
