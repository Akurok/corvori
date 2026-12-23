import { useIsMessageStreaming } from '@/hooks/chat'
import { useIsAwaitingVisibleContinuation } from '@/hooks/chat/messages'
import { useNoteExpansion } from '@/hooks/chat/note-expansion'
import type { MessageRecord } from '@/lib/chat'
import type { MessageRow } from '@/lib/chat/rows'
import { cn, formatDuration } from '@/lib/utils'
import type { UIMessage } from 'ai'
import { useCallback, useId } from 'react'

import { StopWatchIcon } from '@/components/ui/icons'
import { CollapsibleContent } from './collapsible-block'
import { ErrorBlock } from './error-block'
import { FooterNotesContent, FooterNotesTrigger } from './footer-notes'
import { MessageFooterActions } from './message-footer-actions'
import { useMessageHighlightRef } from './message-highlight-context'
import { useMessageList } from './message-list/message-list-context'
import { MessageVersionSwitcher } from './message-version-switcher'

type MessageFooterProps = {
  row: Extract<MessageRow, { kind: 'footer' }>
  message: UIMessage
  messageMeta?: MessageRecord
}

export function MessageFooter({ row, message, messageMeta }: MessageFooterProps) {
  const { actions, duration, notes, senderGroupId } = row
  const notesContentId = useId()
  const list = useMessageList()
  const highlightRef = useMessageHighlightRef(message.id)
  const isStreaming = useIsMessageStreaming(message.id)
  const isGenerating = isStreaming
    || (message as { status?: string }).status === 'processing'
  const awaitingContinuation = useIsAwaitingVisibleContinuation(message.id)
  const [expanded, setExpanded] = useNoteExpansion(notes?.key ?? '')
  const notesOpen = Boolean(notes && expanded)

  const toggleNotes = useCallback(() => {
    if (!notes) return
    list?.onLayoutChange()
    setExpanded(!expanded)
  }, [notes, list, setExpanded, expanded])

  const hasGroupControls = Boolean(actions || duration !== undefined)
  const settled = !row.pending && !isGenerating && !awaitingContinuation
  const showActions = Boolean(actions && settled)
  const showDuration = duration !== undefined && settled

  const error = messageMeta?.metadata?.error

  const versionCount = messageMeta?.versionCount ?? 1
  const selectedVersion = messageMeta?.selectedVersion ?? 1
  const showSwitcher = versionCount > 1 && !isGenerating

  if (!error && !hasGroupControls && !showSwitcher && !notes) {
    return null
  }

  return (
    <div
      ref={highlightRef}
      data-slow='message-footer'
      className='chat-transcript-full-width flex flex-col gap-3 pt-(--message-footer-gap)'
    >
      {error && (
        <div className='px-4'>
          <ErrorBlock messageId={message.id} error={error} />
        </div>
      )}
      {/* Reserve the controls' height even before a continuation has content. */}
      {(showSwitcher || hasGroupControls || notes) && (
        <div
          data-slot='footer-notes-surface'
          data-open={notesOpen}
          className={cn(
            'w-full rounded-2xl px-(--message-footer-inset) ring-1 ring-transparent ring-inset',
            notes
              && 'data-[open=true]:bg-m3-surface-container-low data-[open=true]:ring-border transition-[padding,box-shadow,background-color] duration-200 ease-in-out data-[open=true]:px-(--message-background-padding-inline) data-[open=true]:py-(--message-background-padding-block-start) motion-reduce:transition-none',
          )}
        >
          <div
            className={cn(
              'flex w-full items-center gap-3',
              (hasGroupControls || notes) && 'min-h-6',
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
              <span className='text-muted-foreground/60 flex gap-1 text-xs tabular-nums'>
                <StopWatchIcon className='size-3.5' /> {formatDuration(duration)}
              </span>
            )}
            {notes && (
              <FooterNotesTrigger
                notes={notes}
                open={notesOpen}
                contentId={notesContentId}
                onToggle={toggleNotes}
              />
            )}
            {showActions && (
              <MessageFooterActions
                message={message}
                senderGroupId={senderGroupId}
                className='ml-auto'
              />
            )}
          </div>
          {notes && (
            <CollapsibleContent open={notesOpen} id={notesContentId}>
              <FooterNotesContent notes={notes} />
            </CollapsibleContent>
          )}
        </div>
      )}
    </div>
  )
}
