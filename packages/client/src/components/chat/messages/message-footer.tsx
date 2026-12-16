import { useIsMessageStreaming } from '@/hooks/chat'
import { useIsAwaitingVisibleContinuation } from '@/hooks/chat/messages'
import type { MessageRecord } from '@/lib/chat'
import type { MessageRow } from '@/lib/chat/rows'
import { cn, formatDuration } from '@/lib/utils'
import type { UIMessage } from 'ai'

import { ErrorBlock } from './error-block'
import { MessageFooterActions } from './message-footer-actions'
import { useMessageHighlightRef } from './message-highlight-context'
import { MessageVersionSwitcher } from './message-version-switcher'

type MessageFooterProps = {
  row: Extract<MessageRow, { kind: 'footer' }>
  message: UIMessage
  messageMeta?: MessageRecord
}

export function MessageFooter({ row, message, messageMeta }: MessageFooterProps) {
  const { actions, duration, senderGroupId } = row
  const highlightRef = useMessageHighlightRef(message.id)
  const isStreaming = useIsMessageStreaming(message.id)
  const isGenerating = isStreaming
    || (message as { status?: string }).status === 'processing'
  const awaitingContinuation = useIsAwaitingVisibleContinuation(message.id)

  const hasGroupControls = Boolean(actions || duration !== undefined)
  const settled = !row.pending && !isGenerating && !awaitingContinuation
  const showActions = Boolean(actions && settled)
  const showDuration = duration !== undefined && settled

  const error = messageMeta?.metadata?.error

  const versionCount = messageMeta?.versionCount ?? 1
  const selectedVersion = messageMeta?.selectedVersion ?? 1
  const showSwitcher = versionCount > 1 && !isGenerating

  if (!error && !hasGroupControls && !showSwitcher) {
    return null
  }

  return (
    <div
      ref={highlightRef}
      data-slow='message-footer'
      className='flex w-full flex-col gap-3 pt-(--message-footer-gap)'
    >
      {error && (
        <div className='px-4'>
          <ErrorBlock messageId={message.id} error={error} />
        </div>
      )}
      {/* Reserve the controls' height even before a continuation has content. */}
      {(showSwitcher || hasGroupControls) && (
        <div
          className={cn(
            'flex w-full items-center gap-3',
            hasGroupControls && 'min-h-6',
          )}
        >
          {showSwitcher && (
            <MessageVersionSwitcher
              messageId={message.id}
              selectedVersion={selectedVersion}
              versionCount={versionCount}
              disabled={isStreaming}
            />
          )}
          {showDuration && (
            <span className='text-muted-foreground/80 text-sm tabular-nums'>
              Worked for {formatDuration(duration)}
            </span>
          )}
          {showActions && (
            <MessageFooterActions
              message={message}
              senderGroupId={senderGroupId}
              className='ml-auto'
            />
          )}
        </div>
      )}
    </div>
  )
}
