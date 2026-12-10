import { type FileItem, type FilePreview, isTextFileItem } from '@/hooks/file-previews'
import { ACCEPTED_IMAGE_TYPES, ACCEPTED_VIDEO_TYPES, isDisplayableUrl } from '@/lib/io'
import { cn } from '@/lib/utils'
import { VideoIcon } from '@/components/ui/icons'
import { useState } from 'react'

import type { LightboxEntry } from './lightbox'
import { Skeleton } from './skeleton'

function matchesMediaType(
  types: readonly { mime: string; extensions: readonly string[] }[],
  mime: string,
  filename: string,
) {
  const unknownType = !mime || mime === 'application/octet-stream'
  return types.some(({ mime: type, extensions }) =>
    mime === type
    || (unknownType
      && extensions.some((extension) => filename.endsWith(`.${extension}`)))
  )
}

/** Uses the recorded kind for analyzed files and media heuristics for link previews. */
export function describeFileStripMedia(item: FileItem, preview: FilePreview) {
  if (item.attachmentKind) {
    const video = item.attachmentKind === 'video'
    const knownMedia = video || item.attachmentKind === 'image'
    return {
      media: knownMedia
        ? galleryEntry(item, preview, item.file.type, video)
        : null,
      awaitingMedia: knownMedia && preview.isThumbnailable,
    }
  }

  const mime = item.file.type.split(';', 1)[0]
  const name = item.file.name.toLowerCase()
  const video = matchesMediaType(ACCEPTED_VIDEO_TYPES, mime, name)
  const knownMedia = video || mime.startsWith('image/')
    || matchesMediaType(ACCEPTED_IMAGE_TYPES, mime, name)
  return {
    media: galleryEntry(item, preview, mime, video),
    awaitingMedia: knownMedia && preview.isThumbnailable,
  }
}

function galleryEntry(
  item: FileItem,
  preview: FilePreview,
  mime: string,
  video: boolean,
): LightboxEntry | null {
  if (!isDisplayableUrl(preview.url) || isTextFileItem(item)) return null

  const { url: src, thumbnailUrl } = preview
  const entry = { id: item.id, src, alt: item.file.name }

  if (video) {
    const poster = thumbnailUrl !== item.url
      ? (thumbnailUrl ?? undefined)
      : undefined
    return { ...entry, kind: 'video', poster }
  } // dprint-ignore
  if (mime.startsWith('image/') || (thumbnailUrl && !mime.startsWith('video/'))) {
    const poster = thumbnailUrl
      ?? (preview.previewUrl !== src ? preview.previewUrl : undefined)
    return { ...entry, kind: 'image', poster, dimensions: item.imageDimensions }
  }

  return null
}

type ThumbnailProps = {
  item: FileItem
  media: LightboxEntry
  preview: FilePreview
  onError: () => void
  onOpen?: (trigger: HTMLElement) => void
}

export function FileStripThumbnail(
  { item, media, preview, onOpen, onError }: ThumbnailProps,
) {
  const video = media.kind === 'video'
  const src = video ? media.poster : preview.thumbnailUrl
  const videoSource = item.attachmentKind === 'video'
    ? media.src
    : item.localPreview?.kind === 'video'
    ? item.localPreview.url
    : undefined
  const alt = item.file.name

  const content = src
    ? <ThumbnailImage src={src} alt={alt} onError={onError} />
    : videoSource
    ? (
      <video
        src={videoSource}
        muted
        playsInline
        preload='metadata'
        aria-hidden
        onError={onError}
        className='size-full object-cover'
      />
    )
    : video
    ? (
      <span className='bg-m3-surface-container-high flex size-full items-center justify-center'>
        <VideoIcon />
      </span>
    )
    : <Skeleton className='size-full rounded-lg' />

  if (!onOpen) return content
  return (
    <button
      type='button'
      aria-label={`Open ${alt}`}
      className='file-preview-focus border-input block size-full cursor-zoom-in overflow-hidden rounded-lg border'
      onClick={(event) => onOpen(event.currentTarget)}
    >
      {content}
    </button>
  )
}

function ThumbnailImage({ src, alt, onError }: {
  src: string
  alt: string
  onError: () => void
}) {
  const [loadedSource, setLoadedSource] = useState<string>()
  const loading = loadedSource !== src
  return (
    <span className='relative block size-full'>
      {loading && <Skeleton className='absolute inset-0 rounded-lg' />}
      <img
        src={src}
        alt={alt}
        onLoad={() => setLoadedSource(src)}
        onError={onError}
        className={cn('size-full object-cover', loading && 'invisible')}
      />
    </span>
  )
}
