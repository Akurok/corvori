'use node'

import { analyzeAttachment, type AttachmentAnalysis } from '@cv/core/attachment-analysis'
import { fitsAttachmentImageDimensions } from '@cv/core/attachment-embedding'
import { ATTACHMENT_IMAGE_HARD_LIMIT_BYTES, ATTACHMENT_IMAGE_MAX_DIMENSION, ATTACHMENT_IMAGE_SOURCE_LIMIT_BYTES, ATTACHMENT_IMAGE_TARGET_BYTES } from '@cv/core/const'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { error } from '../../errors'
import { getSubject } from '../../functions'
import type { AttachmentImageDimensions, ConfirmAttachmentArgs } from '../../validators/attachments'
import { decodeBase64 } from '../io/base64'
import { attachmentRanges } from '../tool/attachmentRanges'

export type ConfirmedAttachment = {
  id: Id<'attachments'>
  filename: string
  mediaType: string
  imageDimensions?: AttachmentImageDimensions
}

export async function confirmUpload(
  ctx: ActionCtx,
  upload: ConfirmAttachmentArgs,
): Promise<ConfirmedAttachment> {
  const subject = await getSubject(ctx)
  const prepared = await ctx.runQuery(internal.attachments._prepareConfirmation, {
    ...upload,
    subject,
  })
  if (prepared.confirmed) return confirmationResult(prepared.confirmed)

  const url = await ctx.storage.getUrl(upload.storageId)
  if (!url) error('Attachment data is no longer available', 404)
  const { size } = prepared
  const analysis = await inspectUpload(url, size, upload.filename)
  const previewStorageId = await storeModelPreview(ctx, url, size, analysis)
  return commitUpload(ctx, upload, analysis, previewStorageId)
}

async function inspectUpload(url: string, size: number, filename: string) {
  try {
    return await analyzeAttachment(attachmentRanges(url, size), filename)
  } catch {
    error('Could not read the uploaded file', 502)
  }
}

async function commitUpload(
  ctx: ActionCtx,
  upload: ConfirmAttachmentArgs,
  { mediaType, imageDimensions }: AttachmentAnalysis,
  previewStorageId?: Id<'_storage'>,
) {
  let retainedPreview: Id<'_storage'> | undefined
  try {
    const confirmed = await ctx.runMutation(
      internal.attachments._confirmWithDimensions,
      { ...upload, mediaType, imageDimensions, previewStorageId },
    )
    retainedPreview = confirmed.previewStorageId
    return confirmationResult(confirmed)
  } finally {
    if (previewStorageId && previewStorageId !== retainedPreview) {
      await ctx.storage.delete(previewStorageId).catch(() => undefined)
    }
  }
}

function confirmationResult(
  { id, filename, mediaType, imageDimensions }: ConfirmedAttachment,
) {
  return { id, filename, mediaType, imageDimensions }
}

async function storeModelPreview(
  ctx: ActionCtx,
  imageUrl: string,
  size: number,
  { imageDimensions }: AttachmentAnalysis,
) {
  if (!imageDimensions || size > ATTACHMENT_IMAGE_SOURCE_LIMIT_BYTES) return
  if (
    size < ATTACHMENT_IMAGE_TARGET_BYTES
    && fitsAttachmentImageDimensions(imageDimensions)
  ) return

  try {
    const { postSidecar } = await import('../sidecar')

    const image = await postSidecar<{ data: string; contentType: 'image/webp' }>(
      '/io/image/thumbnail',
      { imageUrl, size: ATTACHMENT_IMAGE_MAX_DIMENSION, fit: 'inside' },
    )

    const bytes = decodeBase64(image.data)
    if (bytes.length >= ATTACHMENT_IMAGE_HARD_LIMIT_BYTES) return

    return await ctx.storage.store(
      new Blob([bytes], { type: image.contentType }),
    )
  } catch {
    // The original remains available when the optional model preview fails.
    return undefined
  }
}
