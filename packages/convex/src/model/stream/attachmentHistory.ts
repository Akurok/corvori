'use node'

import { canEmbedAttachmentClip, canEmbedAttachmentText, isAttachmentClip } from '@cv/core/attachment-embedding'
import { attachmentRef } from '@cv/core/attachments'
import { ATTACHMENT_IMAGE_HARD_LIMIT_BYTES, ATTACHMENT_IMAGE_TARGET_BYTES } from '@cv/core/const'
import { block } from '@cv/core/utils/blocks'
import { fileBlock } from '@cv/core/workspace/blocks'
import { isKnownTextFile } from '@cv/core/workspace/files'

import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { isAttachmentImage } from '../attachments/media'
import { attachmentProviderClip, attachmentProviderImage, attachmentProviderText, getProviderAttachment, type ProviderAttachment } from '../attachments/providerContent'

export { activeAttachmentMessages } from '../attachments/media'

export type ClipEmbedding = {
  supported: boolean
  remainingBytes: number
  warnings: string[]
}

export type AttachmentResolveOptions = {
  mediaActive: boolean
  omitMedia?: boolean
  copyEnabled?: boolean
  readerEnabled: boolean
  toolMediaActive: boolean
  clips?: ClipEmbedding
}

/** Keeps an original reference alongside any provider-visible preview. */
export async function resolveAttachmentHistoryParts(
  ctx: ActionCtx,
  part: unknown,
  options: AttachmentResolveOptions,
) {
  if (!isAttachmentPart(part)) return [unavailableAttachment(part)]
  const attachment = await getProviderAttachment(ctx, part.attachmentId)
  if (!attachment) return [unavailableAttachment(part)]

  const embed = options.mediaActive && part.embed !== false && !part.publishedByTool
  const preview = embed
    ? await attachmentPreview(ctx, part, attachment, options)
    : undefined
  const descriptor = attachmentDescriptor(part.attachmentId, attachment, options)
  const metadata = { type: 'text' as const, text: descriptor }
  return preview ? [metadata, preview] : [metadata]
}

function unavailableAttachment(part: unknown) {
  const { filename, mediaType } = (part ?? {}) as {
    filename?: string
    mediaType?: string
  }
  return {
    type: 'text' as const,
    text: block('attachment', 'Attachment contents are unavailable.', {
      filename: filename ?? 'attachment',
      mediaType: mediaType ?? 'application/octet-stream',
    }),
  }
}

async function attachmentPreview(
  ctx: ActionCtx,
  { attachmentId, embed }: AttachmentPart,
  file: ProviderAttachment,
  options: AttachmentResolveOptions,
) {
  if (isAttachmentClip(file.mediaType)) {
    if (embed !== true || options.omitMedia || !options.clips) return
    return embedClip(ctx, file, options.clips)
  }
  if (isAttachmentImage(file.mediaType)) {
    if (options.omitMedia) return
    const byteLimit = embed
      ? ATTACHMENT_IMAGE_HARD_LIMIT_BYTES
      : ATTACHMENT_IMAGE_TARGET_BYTES
    const image = await attachmentProviderImage(ctx, file, byteLimit)
    if (!image) return
    return {
      type: 'file' as const,
      url: `data:${image.mediaType};base64,${image.data}`,
      mediaType: image.mediaType,
      filename: file.filename,
    }
  }

  if (!canEmbedAttachmentText(file)) return
  const text = await attachmentProviderText(ctx, file)
  if (text === undefined) return
  return {
    type: 'text' as const,
    text: fileBlock(attachmentRef(attachmentId, file.filename), text),
  }
}

async function embedClip(
  ctx: ActionCtx,
  file: ProviderAttachment,
  clips: ClipEmbedding,
) {
  if (!clips.supported) {
    clips.warnings.push(
      `“${file.filename}” stayed local because this connection does not support clip embedding.`,
    )
    return
  }
  if (
    !canEmbedAttachmentClip(file.mediaType, file.byteLength)
    || file.byteLength > clips.remainingBytes
  ) {
    clips.warnings.push(
      `“${file.filename}” stayed local because it exceeds the clip embedding limit.`,
    )
    return
  }
  const clip = await attachmentProviderClip(ctx, file)
  if (clip) clips.remainingBytes -= file.byteLength
  else clips.warnings.push(`“${file.filename}” could not be loaded for embedding.`)
  return clip
}

function attachmentDescriptor(
  attachmentId: string,
  attachment: {
    filename: string
    mediaType: string
    byteLength?: number
  },
  { readerEnabled, copyEnabled }: AttachmentResolveOptions,
) {
  const reference = attachmentRef(attachmentId, attachment.filename)
  const canRead = readerEnabled && (
    isKnownTextFile(attachment.mediaType, attachment.filename)
    || isAttachmentImage(attachment.mediaType)
  )
  return block(
    'attachment',
    [
      ...(canRead
        ? ['Use read_attachment with this reference to read its contents.']
        : []),
      ...(copyEnabled
        ? [
          'Use copy_attachment with this reference to work with the original file.',
        ]
        : []),
    ].join(' ') || 'Original file stored in this session.',
    {
      reference,
      filename: attachment.filename,
      mediaType: attachment.mediaType,
      bytes: String(attachment.byteLength ?? 'unknown'),
    },
  )
}

type AttachmentPart = {
  type: 'file'
  attachmentId: Id<'attachments'>
  embed?: boolean
  publishedByTool?: boolean
}

function isAttachmentPart(part: unknown): part is AttachmentPart {
  return (
    typeof part === 'object'
    && part !== null
    && (part as { type?: unknown }).type === 'file'
    && typeof (part as { attachmentId?: unknown }).attachmentId === 'string'
  )
}
