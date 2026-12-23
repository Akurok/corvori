import { isPlanSnapshotPart } from '@cv/core/utils/presented-plan'

import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'

export async function readPresentation(ctx: QueryCtx, partId: string) {
  const id = ctx.db.normalizeId('planPresentations', partId)
  return id ? ctx.db.get(id) : null
}

export function getStreamPresentation(
  ctx: QueryCtx,
  streamId: Id<'streams'>,
  { messageId, version }: Doc<'messageContents'>,
) {
  return ctx.db.query('planPresentations')
    .withIndex('by_streamId_messageId_version',
      q => q.eq('streamId', streamId).eq('messageId', messageId).eq('version', version))
    .unique()
}

export async function copyPresentationParts(
  ctx: MutationCtx,
  message: Doc<'messages'>,
  sessionId: Id<'sessions'>,
  parts: unknown[],
) {
  const copied: Id<'planPresentations'>[] = []
  const mapped = await Promise.all(parts.map(async part => {
    if (!isPlanSnapshotPart(part)) return [part]
    const snapshot = await readPresentation(ctx, part.presentationId)
    if (snapshot?.messageId !== message._id) return []
    const presentationId = await ctx.db.insert('planPresentations', {
      sessionId,
      messageId: message._id,
      version: 1,
      content: snapshot.content,
      revision: snapshot.revision,
      status: snapshot.status,
      callIds: [],
    })
    copied.push(presentationId)
    return [{ ...part, presentationId }]
  }))
  return { parts: mapped.flat(), copied }
}

export async function removePresentationParts(
  ctx: MutationCtx,
  message: Doc<'messages'>,
  parts: unknown[],
) {
  for (const part of parts.filter(isPlanSnapshotPart)) {
    const snapshot = await readPresentation(ctx, part.presentationId)
    if (snapshot?.messageId !== message._id) continue
    await ctx.db.delete(snapshot._id)
    const plan = await ctx.db.query('plans')
      .withIndex('by_sessionId', q => q.eq('sessionId', message.sessionId))
      .unique()
    if (plan?.currentPresentationId === snapshot._id) {
      await ctx.db.patch(plan._id, { currentPresentationId: undefined })
    }
  }
}
