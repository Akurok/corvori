import { ATTACHMENT_IMAGE_MAX_DIMENSION, FILE_TEXT_MAX_BYTES } from './const'
import { isKnownTextFile, isKnownTextMediaType } from './workspace/files'

export function fitsAttachmentImageDimensions(
  { width, height }: { width: number; height: number },
) {
  const dimension = Math.max(width, height)
  return Number.isSafeInteger(dimension)
    && dimension <= ATTACHMENT_IMAGE_MAX_DIMENSION
    && width > 0 && height > 0
}

export function canEmbedAttachmentText(
  { mediaType, filename, byteLength }: {
    mediaType: string
    filename: string
    byteLength: number
  },
) {
  if (byteLength > FILE_TEXT_MAX_BYTES) return false
  const type = mediaType.split(';', 1)[0]?.trim().toLowerCase()
  return !type || type === 'application/octet-stream'
    ? isKnownTextFile(type, filename)
    : isKnownTextMediaType(type)
}
