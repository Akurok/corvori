import { Popover } from '@/components/ui'
import { QuoteIcon, ReplyIcon } from '@/components/ui/icons'
import { cn } from '@/lib/utils'
import type { ReplyQuote } from '@cv/convex/validators/messages'
import { markdownPlainText } from '@cv/core/utils/markdown-preview'
import { toDisplayName } from '@cv/core/utils/names'

import { useMessageEdit } from './editor/message-edit-context'
import { useMessageHighlightRef } from './message-highlight-context'
import { RemoveReplyButton, ReplyPreviewContent, ReplyQuoteCard, useJumpToMessage } from './reply-quote'

type ReplyReferencesProps = {
  quotes: readonly ReplyQuote[]
  draft?: boolean
  ref?: React.Ref<HTMLDivElement>
  onRemoveAt?: (index: number) => void
  onClear?: () => void
}

/** Shows the same reference layout before and after sending. */
export function ReplyReferences(
  { quotes, draft, ref, onRemoveAt, onClear }: ReplyReferencesProps,
) {
  const first = quotes[0]
  if (!first) return null
  if (quotes.length === 1) {
    return (
      <ReplyQuoteCard
        ref={ref}
        quote={first}
        draft={draft}
        onRemove={onRemoveAt ? () => onRemoveAt(0) : onClear}
      />
    )
  }

  return (
    <div
      ref={ref}
      role='group'
      aria-label='Reply references'
      data-slot='reply-quote-list'
      className='flex w-full min-w-0 flex-wrap items-center gap-1.5'
    >
      {quotes.map((quote, index) => (
        <ReplyChip
          key={JSON.stringify([quote.target, quote.sender, quote.text, index])}
          quote={quote}
          draft={draft}
          onRemove={onRemoveAt ? () => onRemoveAt(index) : undefined}
        />
      ))}
      {onClear && <RemoveReplyButton label='Remove reply quotes' onClick={onClear} />}
    </div>
  )
}

export function MessageReplyReferences(
  { messageId, quotes }: { messageId: string; quotes: readonly ReplyQuote[] },
) {
  const ref = useMessageHighlightRef(messageId)
  const edit = useMessageEdit()
  const onClear = edit?.editingMessageId === messageId
    ? edit.onRemoveReplyQuote
    : undefined
  return <ReplyReferences ref={ref} quotes={quotes} onClear={onClear} />
}

type ReplyChipProps = Pick<ReplyReferencesProps, 'draft'> & {
  quote: ReplyQuote
  onRemove?: () => void
}

const CHIP_SURFACE =
  'flex min-w-0 items-center gap-1.5 rounded-full py-1.5 pl-2.5 pr-2 text-left'
const CHIP_INTERACTION =
  'hover:bg-m3-surface-container-high focus-visible:ring-ring cursor-pointer focus-visible:ring-1 focus-visible:outline-none'

function ReplyChip({ quote, draft, onRemove }: ReplyChipProps) {
  const jump = useJumpToMessage(draft ? undefined : quote.target)
  const sender = toDisplayName(quote.senderName)
  const excerpt = (quote.plainText ? quote.text : markdownPlainText(quote.text))
    || (quote.target ? 'No quoted text' : 'Original message unavailable')
  const label = `${sender}: ${excerpt}`
  const Icon = quote.plainText ? QuoteIcon : ReplyIcon
  const content = (
    <>
      <Icon className='text-m3-primary size-3.5 shrink-0' />
      <span className='text-muted-foreground max-w-24 truncate text-xs'>{sender}</span>
      <span className='max-w-40 truncate text-sm' data-slot='reply-quote-excerpt'>
        {excerpt}
      </span>
    </>
  )

  return (
    <div
      data-slot='reply-quote-chip'
      className='bg-m3-surface-container-low flex max-w-full min-w-0 items-center rounded-full border'
    >
      {draft
        ? (
          <Popover>
            <Popover.Trigger
              type='button'
              title={label}
              className={cn(CHIP_SURFACE, CHIP_INTERACTION)}
            >
              {content}
            </Popover.Trigger>
            <ReplyPreviewContent quote={quote} side='top' />
          </Popover>
        )
        : jump
        ? (
          <button
            type='button'
            onClick={jump}
            title={label}
            className={cn(CHIP_SURFACE, CHIP_INTERACTION)}
          >
            {content}
          </button>
        )
        : <div className={CHIP_SURFACE}>{content}</div>}
      {onRemove && (
        <RemoveReplyButton label={`Remove reply to ${label}`} onClick={onRemove} />
      )}
    </div>
  )
}
