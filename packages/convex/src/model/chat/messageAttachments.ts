import { ATTACHMENT_IMAGE_HARD_LIMIT_BYTES } from '@cv/core/const'

import type { Doc, Id } from '../../_generated/dataModel'
import { error } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import type { SendMessageArgs } from '../../validators/messages'
import { createReference } from '../attachments/files'
import { isAttachmentImage } from '../attachments/media'
import { resolveAttachmentShares, resolveShare } from './sharedAttachments'

type MessageAttachment = {
  attachment: Doc<'attachments'>
  embed: boolean
}

export async function loadMessageAttachments(
  ctx: AuthMutationCtx,
  args: SendMessageArgs,
  resolveShares: boolean,
) {
  const canEmbed = (args.attachments?.some((input) => input.embed) ?? false)
    && !!(await ctx.db.query('sessionAgents')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', args.sessionId))
      .first())
  const staged = await loadStagedAttachments(ctx, args, canEmbed)
  const seen = new Set(Array.from(staged.values(), (file) => file.attachment.fileId))
  const attachments: MessageAttachment[] = []
  const matches = new Map<string, Awaited<ReturnType<typeof resolveShare>>>()

  async function addSharedFile(file: Doc<'attachmentFiles'>, embed = false) {
    if (seen.has(file._id)) return
    seen.add(file._id)
    if (embed) await assertImageWithinHardLimit(ctx, file)
    const attachment = await createReference(ctx, {
      file,
      sessionId: args.sessionId,
      uploaderId: ctx.userId,
    })
    attachments.push({ attachment, embed })
  }

  for (const input of args.attachments ?? []) {
    if ('id' in input) {
      const attachment = staged.get(input.id)
      if (attachment) attachments.push(attachment)
      staged.delete(input.id)
      continue
    }
    if (matches.has(input.shareUrl)) continue
    const share = await resolveShare(ctx, input.shareUrl)
    if (!share) error('Shared attachment is no longer available', 409)
    matches.set(input.shareUrl, share)
    await addSharedFile(share.file, canEmbed && input.embed === true)
  }

  if (!resolveShares) return { attachments, content: args.content }

  const { files, content } = await resolveAttachmentShares(
    ctx,
    args.content,
    matches,
  )
  for (const file of files.values()) await addSharedFile(file)

  return { attachments, content }
}

async function loadStagedAttachments(
  ctx: AuthMutationCtx,
  args: SendMessageArgs,
  canEmbed: boolean,
) {
  const staged = new Map<Id<'attachments'>, MessageAttachment>()
  for (const input of args.attachments ?? []) {
    if (!('id' in input) || staged.has(input.id)) continue
    const { id } = input
    const embed = canEmbed && input.embed === true
    const attachment = await ctx.db.get(id)
    if (
      !attachment
      || attachment.sessionId !== args.sessionId
      || attachment.uploaderId !== ctx.userId
      || attachment.messageId
      || attachment.pendingSendId !== args.attachmentSendId
    ) {
      error('Invalid staged attachment', 409)
    }
    if (embed && isAttachmentImage(attachment.mediaType)) {
      const file = await ctx.db.get(attachment.fileId)
      if (file) await assertImageWithinHardLimit(ctx, file)
    }
    staged.set(id, { attachment, embed })
  }
  return staged
}

async function assertImageWithinHardLimit(
  ctx: AuthMutationCtx,
  file: Doc<'attachmentFiles'>,
) {
  if (!isAttachmentImage(file.mediaType)) return
  if (file.byteLength < ATTACHMENT_IMAGE_HARD_LIMIT_BYTES) return
  if (file.previewStorageId) {
    const preview = await ctx.db.system.get('_storage', file.previewStorageId)
    if (preview && preview.size < ATTACHMENT_IMAGE_HARD_LIMIT_BYTES) return
  }
  error(
    `“${file.filename}” is too large to embed. Embedded images must be under 5 MiB.`,
    413,
  )
}
