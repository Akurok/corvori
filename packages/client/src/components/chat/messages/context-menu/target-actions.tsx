import { ContextMenu } from '@/components/ui/context-menu'
import { downloadAttachment } from '@/lib/chat/attachment-download'
import { writeClipboardText } from '@/lib/clipboard'
import { toast, toastError } from '@/lib/notifications'
import { DownloadIcon, LinkIcon } from '@/components/ui/icons'

export type MessageTarget = {
  attachment?: HTMLElement
  anchor?: HTMLAnchorElement
  link?: string
  download?: { url: string; filename: string }
}

export function resolveMessageTarget(
  target: Element | null,
): MessageTarget | null {
  const attachment = target?.closest<HTMLElement>('[data-attachment-name]')
  if (attachment) {
    const { attachmentName, attachmentUrl, attachmentShareUrl } =
      attachment.dataset
    const link =
      attachmentShareUrl ??
      (attachmentUrl && /^https?:\/\//i.test(attachmentUrl)
        ? attachmentUrl
        : undefined)
    const download =
      attachmentUrl && attachmentName
        ? { url: attachmentUrl, filename: attachmentName }
        : undefined
    return { attachment, link, download }
  }

  const anchor = target?.closest<HTMLAnchorElement>('a[href]:not([href=""])')
  return anchor?.href ? { anchor, link: anchor.href } : null
}

type TargetActionsProps = {
  target: MessageTarget
  onPreviewTarget?: (active: boolean, source?: unknown) => void
}

export function TargetActions({ target, onPreviewTarget }: TargetActionsProps) {
  const { link, download } = target

  return (
    <>
      {download && (
        <ContextMenu.Item
          onPreviewChange={onPreviewTarget}
          onSelect={() =>
            void downloadAttachment(download.url, download.filename)
          }
        >
          <DownloadIcon />
          Download
        </ContextMenu.Item>
      )}
      {link && (
        <ContextMenu.Item
          onPreviewChange={onPreviewTarget}
          onSelect={() => void copyLink(link)}
        >
          <LinkIcon />
          Copy Link
        </ContextMenu.Item>
      )}
    </>
  )
}

async function copyLink(link: string) {
  try {
    await writeClipboardText(link)
    toast.success('Link copied')
  } catch (error) {
    toastError(error, 'Failed to copy link')
  }
}
