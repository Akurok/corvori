'use node'

import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import type { AttachmentImageDimensions } from '../../validators/attachments'

export async function readStoredAttachmentImageDimensions(
  storage: ActionCtx['storage'],
  storageId: Id<'_storage'>,
) {
  const blob = await storage.get(storageId)
  if (!blob) return
  return readAttachmentImageDimensions(new Uint8Array(await blob.arrayBuffer()))
}

/** Reads display-oriented dimensions from the original image header. */
export async function readAttachmentImageDimensions(
  bytes: Uint8Array,
): Promise<AttachmentImageDimensions | undefined> {
  const { readImageHeader } = await import('@cv/core/image-header')
  return readImageHeader(bytes)?.imageDimensions
}
