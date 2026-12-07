'use node'

import { attachmentRef } from '@cv/core/attachments'
import { block } from '@cv/core/utils/blocks'
import { fileBlock } from '@cv/core/workspace/blocks'
import { isKnownTextFile, isKnownTextMediaType } from '@cv/core/workspace/files'

import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { isAttachmentImage } from '../attachments/media'
import { attachmentProviderImage, attachmentProviderText, getProviderAttachment, type ProviderAttachment } from '../attachments/providerContent'

export { activeAttachmentMessages } from '../attachments/media'

export type AttachmentResolveOptions = {
  mediaActive: boolean
  omitMedia?: boolean
  copyEnabled?: boolean
  readerEnabled: boolean
  toolMediaActive: boolean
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

  const preview = options.mediaActive && !part.publishedByTool
    ? await attachmentPreview(ctx, part.attachmentId, attachment, options)
    : undefined
  const descriptor = attachmentDescriptor(part.attachmentId, attachment,
    options)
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
  id: Id<'attachments'>,
  file: ProviderAttachment,
  options: AttachmentResolveOptions,
) {
  if (isAttachmentImage(file.mediaType)) {
    if (options.omitMedia) return
    const image = await attachmentProviderImage(ctx, file)
    if (!image) return
    return {
      type: 'file' as const,
      url: `data:${image.mediaType};base64,${image.data}`,
      mediaType: image.mediaType,
      filename: file.filename,
    }
  }

  if (!canEmbedText(file)) return
  const text = await attachmentProviderText(ctx, file)
  if (text === undefined) return
  return {
    type: 'text' as const,
    text: fileBlock(attachmentRef(id, file.filename), text),
  }
}

function canEmbedText(file: ProviderAttachment) {
  const mediaType = file.mediaType.split(';', 1)[0]?.trim().toLowerCase()
  if (!mediaType || mediaType === 'application/octet-stream') {
    return isKnownTextFile(mediaType, file.filename)
  }
  return isKnownTextMediaType(mediaType)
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

function isAttachmentPart(part: unknown): part is {
  type: 'file'
  attachmentId: Id<'attachments'>
  publishedByTool?: boolean
} {
  return (
    typeof part === 'object'
    && part !== null
    && (part as { type?: unknown }).type === 'file'
    && typeof (part as { attachmentId?: unknown }).attachmentId === 'string'
  )
}
