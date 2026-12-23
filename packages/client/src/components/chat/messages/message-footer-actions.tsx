import { TooltipButton } from '@/components/ui'
import { CopyButton } from '@/components/ui/copy-button'
import { ArrowReloadHorizontalIcon, GitBranchIcon } from '@/components/ui/icons'
import { useMessageStore, useRetryMessage } from '@/hooks/chat'
import { extractTextFromMessage } from '@/lib/chat'
import type { MessageRow } from '@/lib/chat/rows'
import { cn } from '@/lib/utils'
import type { UIMessage } from 'ai'
import { useContext } from 'react'

import { useMessage } from './message-context'
import { VirtualizedRowsContext } from './message-list/message-list-context'

const ACTION_BUTTON_CLASS =
  'text-muted-foreground/80 hover:text-foreground size-6 cursor-pointer [&_svg]:size-3.5!'

export type MessageFooterActionsProps = {
  message: UIMessage
  senderGroupId?: string
  className?: string
}

/** Collects copyable text for a standalone message or its sender group. */
function copyableFooterText(
  message: UIMessage,
  senderGroupId: string | undefined,
  rows: readonly MessageRow[],
  getMessage: (id: string) => UIMessage | null,
  fallbackText?: string,
) {
  if (!senderGroupId) return fallbackText ?? extractTextFromMessage(message)

  const seen = new Set<string>()
  const parts: string[] = []
  for (const row of rows) {
    if (row.kind === 'hidden' || row.kind === 'note-group') continue
    if (row.senderGroupId !== senderGroupId && row.messageId !== senderGroupId) {
      continue
    }
    if (seen.has(row.messageId)) continue
    seen.add(row.messageId)
    const entry = row.messageId === message.id
      ? message
      : getMessage(row.messageId)
    const text = entry ? extractTextFromMessage(entry) : ''
    if (text) parts.push(text)
  }
  return parts.join('\n\n')
}

/** Renders icon-only quick actions in a message footer. */
export function MessageFooterActions({
  message,
  senderGroupId,
  className,
}: MessageFooterActionsProps) {
  const messageCtx = useMessage()
  const store = useMessageStore()
  const { rows } = useContext(VirtualizedRowsContext)
  const retryMessage = useRetryMessage()

  const copyText = copyableFooterText(
    message,
    senderGroupId,
    rows,
    store.getMessage,
    messageCtx?.content,
  )
  const canRetry = Boolean(messageCtx?.canMutate && message.role === 'assistant')

  return (
    <div
      data-slot='message-footer-actions'
      className={cn('-mr-1.25 flex items-center gap-0.5', className)}
    >
      {copyText && (
        <CopyButton
          value={copyText}
          variant='stealth'
          tooltip='Copy message'
          aria-label='Copy message'
          className={ACTION_BUTTON_CLASS}
        />
      )}
      {canRetry && (
        <TooltipButton
          variant='stealth'
          tooltip='Retry message'
          className={ACTION_BUTTON_CLASS}
          onClick={() => retryMessage(message.id)}
        >
          <ArrowReloadHorizontalIcon />
        </TooltipButton>
      )}
      <TooltipButton
        variant='stealth'
        tooltip='Branch session'
        className={ACTION_BUTTON_CLASS}
        onClick={() => {}}
      >
        <GitBranchIcon />
      </TooltipButton>
    </div>
  )
}
