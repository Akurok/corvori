import { replyQuotesFor } from '@cv/core/reply-quote'

import type { Id } from '../../_generated/dataModel'
import { error } from '../../errors'
import { type AuthMutationCtx } from '../../functions'
import * as Attachments from '../attachments/files'
import { replaceReplyQuotes } from '../chat/quoteLinks'
import { remapReplyQuote } from '../chat/replies'
import { insertMessage, withParts } from '../messageContents'
import { finalizeMessageParts, notACommandChip } from '../messages'
import { copyPresentationParts } from '../planPresentationParts'
import { getBySession as getPlan, upsert as upsertPlan } from '../plans'
import { portableContextExtra } from '../stream/contextNotes'
import { duplicateAuthorProfiles } from './authorProfileLifecycle'
import { assertSessionsIdle, sessionFamilies } from './folderTransitionSessions'
import { getActiveStream, grantMembership, requireOwner } from './memberships'
import { getState, patchState } from './state'

/**
 * Deep copies a conversation into a fresh session owned by the caller.
 * What carries over:
 * - Message history (without versioning)
 * - Linked agents
 * - Folder and its source directories
 * - Plan
 * - Environment variables
 * - Media
 * - Session files, once the sidecar completes its copy
 *
 * Blobs are shared by reference with the source, which is safe because
 * attachment removal is refcount-aware. Large offloaded tool outputs keep
 * pointing at the source's blob and fall back to their preview if the source
 * deletes them.
 */
export async function duplicate(
  ctx: AuthMutationCtx,
  { sessionId, title }: { sessionId: Id<'sessions'>; title?: string },
  files?: { token: string },
) {
  const { session } = await requireOwner(ctx, sessionId, ctx.userId)
  if (session.contextLock) error('Folder sources are being updated', 409)
  if (session.sessionFilesPending) error('Session files are being copied', 409)
  if (session.documentId) error('Duplicate the document from Documents', 409)
  if (session.parent) error('Sub-agent sessions cannot be duplicated', 409)
  if (await getActiveStream(ctx, sessionId)) error('Session is busy', 409)

  const family = files ? await sessionFamilies(ctx, [session]) : []
  if (files) {
    await assertSessionsIdle(ctx, family)
    await ctx.db.patch(sessionId, { contextLock: files.token })
  }

  const now = Date.now()
  const baseTitle = title?.trim() || session.title || session.firstMessagePreview
    || 'New chat'
  const newTitle = `${baseTitle} (copy)`

  const newSessionId = await ctx.db.insert('sessions', {
    ownerId: ctx.userId,
    ...(files && { sessionFilesPending: true }),
    folderId: session.folderId,
    title: newTitle,
    activeAgentId: session.activeAgentId,
    ...(session.model ? { model: session.model } : {}),
    reasoningEffort: session.reasoningEffort,
    mode: session.mode,
    // A copy starts enabled even when its source was disabled
    settings: session.settings
      ? { ...session.settings, disabled: undefined }
      : undefined,
    lastMessageAt: now,
    lastMessagePreview: session.lastMessagePreview,
    firstMessagePreview: session.firstMessagePreview,
  })

  await grantMembership(ctx, {
    sessionId: newSessionId,
    userId: ctx.userId,
    role: 'owner',
    ...(files && { hidden: true }),
    groupKey: session.folderId ?? 'ungrouped',
    lastMessageAt: now,
    title: newTitle,
  })

  const links = await ctx.db
    .query('sessionAgents')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .collect()
  for (const link of links) {
    await ctx.db.insert('sessionAgents', {
      sessionId: newSessionId,
      agentId: link.agentId,
      addedBy: ctx.userId,
    })
  }

  const plan = await getPlan(ctx, sessionId)
  if (plan) {
    await upsertPlan(ctx, newSessionId, plan.content, {
      status: plan.status,
      dirty: plan.dirty,
    })
  }

  const state = await getState(ctx, sessionId)
  if (state?.environment) {
    await patchState(ctx, newSessionId, { environment: state.environment })
  }

  const messages = await ctx.db
    .query('messages')
    .withIndex('by_sessionId_position', (q) => q.eq('sessionId', sessionId))
    .filter(notACommandChip)
    .order('asc')
    .collect()

  const copied = messages.filter((message) => message.status !== 'processing')
  const partsByMessage = new Map<Id<'messages'>, unknown[]>()
  const referencedAttachmentIds = new Set<string>()
  for (const message of copied) {
    const { parts } = await withParts(ctx, message)
    partsByMessage.set(message._id, parts)
    for (const id of Attachments.referencedAttachmentIds(parts)) {
      referencedAttachmentIds.add(id)
    }
  }

  const oldAttachments = await ctx.db
    .query('attachments')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .collect()
  const attachmentMap = new Map<Id<'attachments'>, Id<'attachments'>>()
  for (const attachment of oldAttachments) {
    if (!referencedAttachmentIds.has(attachment._id)) continue
    const copyId = await ctx.db.insert('attachments', {
      fileId: attachment.fileId,
      storageId: attachment.storageId,
      previewStorageId: attachment.previewStorageId,
      uploaderId: attachment.uploaderId,
      sessionId: newSessionId,
      filename: attachment.filename,
      mediaType: attachment.mediaType,
    })
    attachmentMap.set(attachment._id, copyId)
  }

  const attachmentCopyByMessage = new Map<Id<'messages'>, Id<'attachments'>>()
  for (const attachment of oldAttachments) {
    const copyId = attachmentMap.get(attachment._id)
    if (attachment.messageId && copyId) {
      attachmentCopyByMessage.set(attachment.messageId, copyId)
    }
  }

  const messageIdMap = new Map<Id<'messages'>, Id<'messages'>>()
  const remapSender = await duplicateAuthorProfiles(
    ctx,
    sessionId,
    newSessionId,
  )
  for (const message of copied) {
    const parts = Attachments.remapPartAttachmentIds(
      partsByMessage.get(message._id) ?? [],
      attachmentMap,
    )

    const extra = portableContextExtra(message)
    const plans = await copyPresentationParts(ctx, message, newSessionId, parts)
    const { messageId } = await insertMessage(
      ctx,
      {
        sessionId: newSessionId,
        sender: remapSender(message.sender),
        senderName: message.senderName,
        role: message.role,
        type: message.type,
        status: 'done',
        skipLinkPreviews: true,
        hidden: message.hidden,
        extra: extra && 'event' in extra && extra.participant
          ? { ...extra, participant: remapSender(extra.participant) }
          : extra,
        metadata: message.metadata,
      },
      finalizeMessageParts(plans.parts),
    )
    for (const id of plans.copied) await ctx.db.patch(id, { messageId })
    messageIdMap.set(message._id, messageId)
  }

  for (const message of copied) {
    const quotes = replyQuotesFor(message)
    if (!quotes.length) continue
    const mapped = await Promise.all(quotes.map(async (quote) => ({
      ...await remapReplyQuote(ctx, quote, messageIdMap),
      sender: remapSender(quote.sender),
    })))
    await replaceReplyQuotes(ctx, {
      _id: messageIdMap.get(message._id)!,
      sessionId: newSessionId,
    }, mapped)
  }

  for (const [oldId, newId] of messageIdMap) {
    const copyId = attachmentCopyByMessage.get(oldId)
    if (copyId) await ctx.db.patch(copyId, { messageId: newId })
  }

  if (files) {
    const operationId = await ctx.db.insert('sessionFileOperations', {
      kind: 'duplicate',
      sessionId: newSessionId,
      sourceId: sessionId,
      sessionIds: family.map((entry) => entry._id),
      token: files.token,
      nextAttemptAt: now + 60_000,
    })
    return { sessionId: newSessionId, operationId }
  }
  return { sessionId: newSessionId }
}
