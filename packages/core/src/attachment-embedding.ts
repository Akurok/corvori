import { ATTACHMENT_IMAGE_MAX_DIMENSION, FILE_TEXT_MAX_BYTES } from './const'
import { isKnownTextFile, isKnownTextMediaType } from './workspace/files'

export const ATTACHMENT_CLIP_MAX_BYTES = 10 * 1024 * 1024
export const ATTACHMENT_CLIPS_TOTAL_BYTES = 15 * 1024 * 1024

export function embeddedAudioFormat(mediaType: string) {
  if (mediaType === 'audio/wav') return 'wav'
  if (mediaType === 'audio/mpeg' || mediaType === 'audio/mp3') return 'mp3'
}

export function isAttachmentClip(mediaType: string) {
  return mediaType === 'video/mp4' || mediaType === 'video/webm'
    || embeddedAudioFormat(mediaType) !== undefined
}

export function canEmbedAttachmentClip(mediaType: string, byteLength: number) {
  return isAttachmentClip(mediaType) && byteLength > 0
    && byteLength <= ATTACHMENT_CLIP_MAX_BYTES
}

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
