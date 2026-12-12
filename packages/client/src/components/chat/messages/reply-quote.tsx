import { MarkdownSnippet } from '@/components/markdown'
import { Popover, RippleButton } from '@/components/ui'
import { QuoteIcon, ReplyIcon, XIcon } from '@/components/ui/icons'
import { cn } from '@/lib/utils'
import type { ReplyQuote } from '@cv/convex/validators/messages'
import { toDisplayName } from '@cv/core/utils/names'
import { useCallback } from 'react'

import { useMessageSeek } from './message-seek-context'
import { ReplyAttachmentThumbnail } from './reply-attachment-thumbnail'

const CLAMP = { 1: 'line-clamp-1', 2: 'line-clamp-2' } as const

/** Flattens markdown blocks so an excerpt reads as a few plain lines. */
const EXCERPT_MARKDOWN = [
  '[&_*]:my-0',
  '[&_:is(h1,h2,h3,h4)]:border-0 [&_:is(h1,h2,h3,h4)]:p-0',
  '[&_:is(h1,h2,h3,h4)]:text-[length:inherit]',
  '[&_:is(img,video,table,hr)]:hidden',
].join(' ')

export type ReplyQuoteCardProps = {
  quote: ReplyQuote
  draft?: boolean
  ref?: React.Ref<HTMLDivElement>
  onRemove?: () => void
}

/** Full-width preview of a standalone reference. */
export function ReplyQuoteCard({
  quote,
  draft,
  ref,
  onRemove,
}: ReplyQuoteCardProps) {
  const jump = useJumpToMessage(draft ? undefined : quote.target)
  const unavailable = !quote.target && !quote.text
  const content = (
    <>
      <span aria-hidden className={cn('w-1 shrink-0', unavailable ? 'bg-border' : 'bg-m3-primary')} />
      <ReplyAttachmentThumbnail quote={quote} />
      <div className='flex min-w-0 flex-1 flex-col gap-0.5 px-3 py-2'>
        {!unavailable && <ReplyQuoteSender quote={quote} />}
        <ReplyQuoteExcerpt quote={quote} lines={2} />
      </div>
    </>
  )

  return (
    <div
      ref={ref}
      data-slot='reply-quote'
      className='bg-m3-surface-container-low flex w-full min-w-0 overflow-hidden rounded-xl border text-left'
    >
      {unavailable ? <div className='flex min-w-0 flex-1'>{content}</div> : (
        <Popover>
          <Popover.Trigger
            nativeButton={false}
            render={<div />}
            className='hover:bg-m3-surface-container focus-visible:ring-ring flex min-w-0 flex-1 cursor-pointer rounded-xl outline-0 transition-colors focus-visible:ring-1 focus-visible:ring-inset'
            onClick={(event) => {
              // Keep links in the Markdown excerpt independently clickable.
              if (event.target instanceof Element && event.target.closest('a')) {
                event.preventBaseUIHandler()
              }
            }}
          >
            {content}
          </Popover.Trigger>
          <ReplyPreviewContent quote={quote} side={draft ? 'top' : 'bottom'} onJump={jump} />
        </Popover>
      )}
      {onRemove && <RemoveReplyButton label={draft ? 'Cancel reply' : 'Remove reply quote'} onClick={onRemove} />}
    </div>
  )
}

type ReplyPreviewContentProps = {
  quote: ReplyQuote
  side: 'top' | 'bottom'
  onJump?: () => void
}

/** Shows the saved excerpt without the line clamp used in the transcript. */
export function ReplyPreviewContent({ quote, side, onJump }: ReplyPreviewContentProps) {
  return (
    <Popover.Content side={side} align='start' aria-label='Reply preview' className='w-sm gap-2'>
      <ReplyQuoteSender quote={quote} />
      <div className='max-h-60 overflow-auto'>
        <ReplyQuoteExcerpt quote={quote} />
      </div>
      {onJump && (
        <Popover.Close
          render={<RippleButton size='sm' variant='surface' className='self-start' />}
          onClick={onJump}
        >
          Jump to message
        </Popover.Close>
      )}
    </Popover.Content>
  )
}

export function RemoveReplyButton({ label, onClick }: { label: string; onClick: () => void }) {
  return (
    <RippleButton
      size='icon-sm'
      variant='surface'
      aria-label={label}
      className='text-muted-foreground mr-1 shrink-0 self-center'
      onClick={onClick}
    >
      <XIcon />
    </RippleButton>
  )
}

/** The quoted participant's role icon and name. */
export function ReplyQuoteSender({ quote }: { quote: ReplyQuote }) {
  const Icon = quote.plainText ? QuoteIcon : ReplyIcon
  return (
    <span className='text-foreground/70 flex min-w-0 items-center gap-1.5 text-xs font-semibold tracking-wide'>
      <Icon className='size-3.5 shrink-0' />
      <span className='truncate'>{toDisplayName(quote.senderName)}</span>
    </span>
  )
}

export type ReplyQuoteExcerptProps = {
  quote: ReplyQuote
  /** Lines shown before the excerpt is elided. */
  lines?: keyof typeof CLAMP
}

/** Displays the quoted excerpt or its unavailable state. */
export function ReplyQuoteExcerpt({ quote, lines }: ReplyQuoteExcerptProps) {
  if (!quote.text) {
    return (
      <span className='text-muted-foreground text-sm italic'>
        {quote.target ? 'No quoted text' : 'Original message unavailable'}
      </span>
    )
  }

  return (
    <div
      data-slot='reply-quote-excerpt'
      className={cn(
        'text-muted-foreground text-sm wrap-anywhere',
        lines && CLAMP[lines],
        EXCERPT_MARKDOWN,
        quote.plainText && 'whitespace-pre-wrap',
      )}
      style={{ fontFamily: 'var(--chat-font-family)' }}
    >
      {quote.plainText ? quote.text : <MarkdownSnippet>{quote.text}</MarkdownSnippet>}
    </div>
  )
}

/** Scrolls to and highlights a quoted message. */
export function useJumpToMessage(target: ReplyQuote['target']) {
  const seek = useMessageSeek()
  const jump = useCallback(() => {
    if (target) seek?.({ messageId: target.id, part: target.part })
  }, [seek, target])

  return target && seek ? jump : undefined
}
