'use node'

import { fitsAttachmentImageDimensions } from '@cv/core/attachment-embedding'
import { ATTACHMENT_IMAGE_HARD_LIMIT_BYTES, FILE_TEXT_MAX_BYTES } from '@cv/core/const'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { encodeBase64 } from '../io/base64'
import { isAttachmentImage } from './media'

const imageTypes = new Map([
  ['avif', 'image/avif'],
  ['bmp', 'image/bmp'],
  ['gif', 'image/gif'],
  ['ico', 'image/x-icon'],
  ['jpg', 'image/jpeg'],
  ['png', 'image/png'],
  ['webp', 'image/webp'],
])

export function getProviderAttachment(
  ctx: ActionCtx,
  id: Id<'attachments'>,
): Promise<ProviderAttachment | null> {
  return ctx.runQuery(internal.attachments._get, { attachmentId: id })
}

export type ProviderAttachment = {
  storageId: Id<'_storage'>
  previewStorageId?: Id<'_storage'>
  previewMediaType?: string
  previewByteLength?: number
  mediaType: string
  filename: string
  byteLength: number
}

export async function attachmentProviderClip(
  ctx: ActionCtx,
  file: ProviderAttachment,
) {
  const blob = await ctx.storage.get(file.storageId)
  if (!blob || blob.size !== file.byteLength) return
  const data = encodeBase64(new Uint8Array(await blob.arrayBuffer()))
  return {
    type: 'file' as const,
    mediaType: file.mediaType,
    filename: file.filename,
    url: `data:${file.mediaType};base64,${data}`,
  }
}

export async function attachmentProviderImage(
  ctx: ActionCtx,
  file: ProviderAttachment,
  byteLimit = ATTACHMENT_IMAGE_HARD_LIMIT_BYTES,
) {
  if (!isAttachmentImage(file.mediaType)) return

  if (file.previewStorageId && file.previewByteLength !== undefined) {
    const preview = await loadImage(
      ctx,
      file.previewStorageId,
      file.previewByteLength,
      file.previewMediaType,
      byteLimit,
    )
    if (preview) return preview
  }

  return loadImage(ctx, file.storageId, file.byteLength, file.mediaType, byteLimit)
}

async function loadImage(
  ctx: ActionCtx,
  id: Id<'_storage'>,
  size: number,
  mediaType: string | undefined,
  byteLimit: number,
) {
  const type = mediaType?.split(';', 1)[0]?.trim().toLowerCase()
  if (!isAttachmentImage(type) || size >= byteLimit) return
  const blob = await ctx.storage.get(id)
  if (!blob?.size || blob.size >= byteLimit) return

  const bytes = new Uint8Array(await blob.arrayBuffer())
  const { imageSize } = await import('image-size-next')
  try {
    const image = imageSize(bytes)
    const detected = image.type && imageTypes.get(image.type)
    if (!detected || detected !== type) return
    if (!fitsAttachmentImageDimensions(image)) return

    return { data: encodeBase64(bytes), mediaType: detected }
  } catch {
    return undefined
  }
}

export async function attachmentProviderText(
  ctx: ActionCtx,
  file: ProviderAttachment,
) {
  if (file.byteLength > FILE_TEXT_MAX_BYTES) return
  const blob = await ctx.storage.get(file.storageId)
  if (!blob || blob.size > FILE_TEXT_MAX_BYTES) return

  const bytes = new Uint8Array(await blob.arrayBuffer())
  if (bytes.includes(0)) return
  try {
    return new TextDecoder('utf-8', { fatal: true }).decode(bytes)
  } catch {
    return undefined
  }
}
