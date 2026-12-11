import {
  type AttachmentUploadStatus,
  type FileItem,
  type FilePreview,
  isTextFileItem,
  useFilePreviews,
} from '@/hooks/file-previews'
import { downloadAttachment } from '@/lib/chat/attachment-download'
import { writeClipboardText } from '@/lib/clipboard'
import { isDisplayableUrl } from '@/lib/io'
import { toast, toastError } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import { formatByteLength } from '@cv/core/utils/size'
import { DownloadIcon, FileIcon, LinkIcon, TextCursorInputIcon, XIcon } from '@/components/ui/icons'
import { AnimatePresence, motion, useIsPresent, usePresenceData, useReducedMotion } from 'motion/react'
import { type ReactNode, useState } from 'react'

import { FilterableList, RippleButton, Skeleton } from '../ui'
import type { FilterableListProps } from '../ui'
import { describeFileStripMedia, FileStripThumbnail } from './file-strip-media'
import { type LightboxEntry, useLightbox } from './lightbox'
import { TextFileViewer } from './text-file-viewer'
import { WavyProgressBar } from './wavy-progress-bar'

const DEFAULT_SIZE = 120
const NO_ITEM_ANIMATION = {
  layout: false,
  initial: false as const,
  exit: { opacity: 1, transition: { duration: 0 } },
}
const ANIMATED_ITEM_PROPS = {
  initial: { scale: 0.8, opacity: 0 },
  animate: { scale: 1, opacity: 1 },
  exit: { scale: 0.5, opacity: 0 },
}

export type FileStripProps = Omit<
  FilterableListProps<FileItem>,
  'items' | 'keys' | 'empty' | 'placeholder' | 'render'
> & {
  files: FileItem[]
  onRemove?: (id: string) => void
  onInsertInline?: (id: string) => void
  discardMessage?: { fileId: string; onClick: () => void }
  actionsInContextMenu?: boolean
  size?: number
  noAnimation?: boolean
  /** Hides outgoing cards while the strip still animates its height. */
  hideOnExit?: boolean
}

export function FileStrip(props: FileStripProps) {
  const {
    className,
    files,
    onRemove,
    onInsertInline,
    discardMessage,
    actionsInContextMenu = false,
    size = DEFAULT_SIZE,
    noAnimation = false,
    hideOnExit = false,
    ...rest
  } = props
  const previews = useFilePreviews(files)
  const lightbox = useLightbox()
  const [failedSources, setFailedSources] = useState<Set<string>>(() =>
    new Set()
  )
  const previewsById = new Map(
    files.map((item, index) => {
      const preview = previews[index]
      const source = preview.thumbnailUrl ?? preview.url
      const description = failedSources.has(source)
        ? { media: null, awaitingMedia: false }
        : describeFileStripMedia(item, preview)
      return [item.id, { index, preview, source, ...description }]
    }),
  )
  const gallery = [...previewsById.values()].flatMap(({ media }) =>
    media ? [media] : [],
  )

  const list = files.length > 0 && (
    <FilterableList<FileItem>
      data-slot="file-strip"
      items={files}
      keys={(item) => item.id}
      empty={() => null}
      placeholder={null}
      className={cn(
        'flex w-full min-w-0 flex-wrap items-start gap-4 p-4',
        className,
      )}
      itemProps={noAnimation ? NO_ITEM_ANIMATION : ANIMATED_ITEM_PROPS}
      render={(item) => {
        const description = previewsById.get(item.id)!
        return (
          <FileStripItem
            item={item}
            {...description}
            size={size}
            actionsInContextMenu={actionsInContextMenu}
            onRemove={onRemove}
            onInsertInline={onInsertInline}
            onMediaError={() =>
              setFailedSources((failed) =>
                new Set(failed).add(description.source)
              )}
            onDiscardMessage={discardMessage?.fileId === item.id
              ? discardMessage.onClick
              : undefined}
            onOpen={lightbox
              ? (trigger) => lightbox.openGallery(gallery, item.id, trigger)
              : undefined}
          />
        )
      }}
      {...rest}
    />
  )

  if (noAnimation) return list || null
  return (
    <AnimatePresence mode="wait" custom={hideOnExit}>
      {list && <CollapsibleFileStrip>{list}</CollapsibleFileStrip>}
    </AnimatePresence>
  )
}

function CollapsibleFileStrip({ children }: { children: ReactNode }) {
  const present = useIsPresent()
  const hideOnExit = usePresenceData() === true
  const reducedMotion = useReducedMotion()

  return (
    <motion.div
      className={cn(
        'w-full shrink-0 overflow-hidden',
        !present && hideOnExit && 'invisible',
      )}
      inert={!present}
      aria-hidden={!present || undefined}
      initial={{ height: 0, opacity: 0 }}
      animate={{ height: 'auto', opacity: 1 }}
      exit={{ height: 0, opacity: 0 }}
      transition={{ duration: reducedMotion ? 0 : 0.2, ease: 'easeInOut' }}
    >
      {children}
    </motion.div>
  )
}

type FileStripItemProps = {
  item: FileItem
  index: number
  size: number
  preview: FilePreview
  media: LightboxEntry | null
  awaitingMedia: boolean
  actionsInContextMenu: boolean
  onRemove?: (id: string) => void
  onInsertInline?: (id: string) => void
  onDiscardMessage?: () => void
  onMediaError: () => void
  onOpen?: (trigger: HTMLElement) => void
}

function FileStripItem(props: FileStripItemProps) {
  const { item, index, size, media, awaitingMedia, actionsInContextMenu } =
    props
  const square = !!media || awaitingMedia

  return (
    <div
      className={cn(
        'relative isolate max-w-full rounded-lg',
        square
          ? 'aspect-square'
          : 'bg-m3-surface-container-high/60 hover:bg-m3-surface-container-high/80 border-input flex w-72 flex-wrap items-center border transition-[background]',
      )}
      style={square ? { width: size } : undefined}
      data-attachment-index={actionsInContextMenu ? index : undefined}
      data-attachment-name={actionsInContextMenu ? item.file.name : undefined}
      data-attachment-url={actionsInContextMenu ? item.originalUrl : undefined}
      data-attachment-share-url={actionsInContextMenu ? item.shareUrl : undefined} // prettier-ignore
    >
      {square ? <SquarePreview {...props} /> : <FileCardPreview item={item} />}
      {item.upload?.phase === 'failed' && item.upload.retry && (
        <button
          type="button"
          aria-label={`Retry upload for ${item.file.name}`}
          onClick={item.upload.retry}
          className={cn(
            'bg-m3-surface-container-high text-primary rounded-md px-2 py-1 text-xs hover:underline',
            square ? 'absolute right-1 bottom-1 z-10' : 'mr-2',
          )}
        >
          Retry
        </button>
      )}
      <FileStripItemActions {...props} square={square} />
    </div>
  )
}

function FileStripItemActions({
  item,
  square,
  actionsInContextMenu,
  onInsertInline,
  onRemove,
  onDiscardMessage,
}: Pick<
  FileStripItemProps,
  | 'item'
  | 'actionsInContextMenu'
  | 'onInsertInline'
  | 'onRemove'
  | 'onDiscardMessage'
> & { square: boolean }) {
  if (onDiscardMessage) {
    return (
      <RippleButton
        size="icon"
        variant="surface"
        onClick={onDiscardMessage}
        className={cn('size-7', square ? 'absolute top-1 right-1' : 'mr-2')}
        aria-label="Discard message"
        title="Discard message"
      >
        <XIcon className="size-3" />
      </RippleButton>
    )
  }
  if (actionsInContextMenu && !onRemove) return null

  return (
    <div className={square ? undefined : 'flex max-w-full flex-wrap gap-1 p-2'}>
      {!actionsInContextMenu && (
        <FileActions
          item={item}
          onInsertInline={onInsertInline}
          className={square ? 'absolute right-1 bottom-1' : undefined}
        />
      )}
      {onRemove && (
        <RippleButton
          size="icon"
          variant="surface"
          onClick={() => onRemove(item.id)}
          className={cn(
            'size-7 rounded-full',
            square && 'absolute -top-2 -right-2 size-8',
          )}
          aria-label={`Remove file ${item.file.name}`}
        >
          <XIcon className="size-3" />
        </RippleButton>
      )}
    </div>
  )
}

function FileActions({
  item,
  onInsertInline,
  className,
}: {
  item: FileItem
  onInsertInline?: (id: string) => void
  className?: string
}) {
  const downloadUrl = item.originalUrl
  const copyText = item.shareUrl
  if (!downloadUrl && !item.canInsertInline) return null

  return (
    <div className={cn('flex max-w-full flex-wrap gap-1', className)}>
      {item.canInsertInline && onInsertInline && (
        <RippleButton
          size="icon"
          variant="surface"
          className="size-7 rounded-full"
          aria-label={`Insert ${item.file.name} inline`}
          onClick={() => onInsertInline(item.id)}
        >
          <TextCursorInputIcon className="size-3" />
        </RippleButton>
      )}
      {copyText && (
        <RippleButton
          size="icon"
          variant="surface"
          className="size-7 rounded-full"
          aria-label={`Copy link to ${item.file.name}`}
          onClick={() => {
            void writeClipboardText(copyText)
              .then(() => toast.success('Attachment link copied'))
              .catch((error) =>
                toastError(error, 'Failed to copy attachment link'),
              )
          }}
        >
          <LinkIcon className="size-3" />
        </RippleButton>
      )}
      {downloadUrl && (
        <RippleButton
          size="icon"
          variant="surface"
          className="size-7 rounded-full"
          aria-label={`Download ${item.file.name}`}
          onClick={() => void downloadAttachment(downloadUrl, item.file.name)}
        >
          <DownloadIcon className="size-3" />
        </RippleButton>
      )}
    </div>
  )
}

function SquarePreview(
  { item, media, preview, onOpen, onMediaError }: FileStripItemProps,
) {
  const { byteLength } = item
  return (
    <>
      {media ? (
        <FileStripThumbnail
          item={item}
          media={media}
          preview={preview}
          onOpen={onOpen}
          onError={onMediaError}
        />
      ) : (
        <Skeleton className="size-full rounded-lg" />
      )}
      {byteLength !== undefined && byteLength > 0 && preview.thumbnailUrl && (
        <span className="bg-m3-surface-container/90 pointer-events-none absolute top-1 left-1 rounded-full px-2 py-0.5 text-[10px]">
          {formatByteLength(byteLength)}
        </span>
      )}
      {item.upload && (
        <div
          className={cn(
            'bg-m3-surface-container/95 absolute inset-x-1 bottom-1 rounded-md px-2 py-1 text-xs',
            item.upload.phase === 'failed' && item.upload.retry && 'pr-12',
          )}
        >
          <AttachmentUploadFeedback
            name={item.file.name}
            status={item.upload}
          />
        </div>
      )}
    </>
  )
}

function FileCardPreview({ item }: { item: FileItem }) {
  const { name } = item.file
  const details = (
    <FileCardDetails
      name={name}
      byteLength={item.byteLength}
      upload={item.upload}
    />
  )
  const link = item.shareUrl && item.originalUrl

  return (
    <div className="min-w-0 flex-[1_1_6rem]">
      {isTextFileItem(item) &&
      (item.originalFile || isDisplayableUrl(item.url)) ? (
        <TextFileViewer item={item}>{details}</TextFileViewer>
      ) : link ? (
        <a
          className="file-preview-focus text-primary block rounded-lg"
          aria-label={`Open ${name}`}
          href={link}
          target="_blank"
          rel="noopener noreferrer"
        >
          {details}
        </a>
      ) : (
        details
      )}
    </div>
  )
}

function FileCardDetails({
  name,
  byteLength,
  upload,
}: {
  name: string
  byteLength?: number
  upload?: AttachmentUploadStatus
}) {
  return (
    <span className="flex min-h-15 items-center gap-2.5 px-3 py-2">
      <FileIcon
        className="text-m3-on-surface-variant size-7 shrink-0"
        aria-hidden
      />
      <span className="block min-w-0 flex-1">
        <span title={name} className="block truncate text-sm leading-5">
          {name}
        </span>
        <span className="text-m3-on-surface-variant block min-h-4 text-xs leading-4">
          {upload ? (
            <AttachmentUploadFeedback name={name} status={upload} />
          ) : (
            byteLength !== undefined && formatByteLength(byteLength)
          )}
        </span>
      </span>
    </span>
  )
}

function AttachmentUploadFeedback({
  name,
  status,
}: {
  name: string
  status: AttachmentUploadStatus
}) {
  if (status.phase === 'failed') {
    return (
      <span
        role="status"
        title={status.error}
        className="text-destructive block wrap-break-word"
      >
        {status.error}
      </span>
    )
  }

  const finishing = status.phase === 'finishing'
  return (
    <WavyProgressBar
      aria-label={`Uploading ${name}`}
      aria-valuetext={finishing ? 'Finishing upload' : undefined}
      value={
        finishing
          ? 1
          : status.phase === 'uploading'
            ? status.fraction
            : undefined
      }
    />
  )
}
