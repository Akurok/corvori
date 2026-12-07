import { Accordion, Button } from '@/components/ui'
import { useMessageStore } from '@/hooks/chat/messages'
import { useActiveSessionId } from '@/hooks/chat/session'
import { useStreamProcessingMessageId } from '@/hooks/chat/stream'
import type { MessageRecord } from '@/lib/chat'
import { workForMessage } from '@/lib/chat/adjacent-work'
import type { DetailWindow } from '@/lib/chat/row-expansion-state'
import { type MessageRow, segmentGroupsFor } from '@/lib/chat/rows'
import { getShellJobs } from '@/lib/chat/shell-jobs-store'
import { toolExpansion } from '@/lib/chat/tool-expansion'
import { TRANSCRIPT_OVERSCAN } from '@/lib/chat/transcript-virtualizer'
import { collapsibleShellKeys } from '@/lib/chat/work-shells'
import { workExpansion } from '@/lib/chat/work-state'
import { summarizeWork } from '@/lib/chat/work-summary'
import { cn } from '@/lib/utils'
import type { UIMessage } from 'ai'
import { type MouseEvent, useLayoutEffect, useMemo, useRef, useState, useSyncExternalStore } from 'react'

import { useMessageHighlightRef } from './message-highlight-context'
import { useMessageList } from './message-list/message-list-context'
import { getMountedTransitionRows } from './virtualized-row-transition'

type WorkBlockProps = {
  row: Extract<MessageRow, { kind: 'work' }>
  message: UIMessage
  record?: MessageRecord
  toolErrors?: string[]
}

/** Toggles virtualized work rows without mounting a second scrolling container. */
export function WorkBlock({
  row,
  message,
  record,
  toolErrors,
}: WorkBlockProps) {
  const workId = row.work.id
  const open = useSyncExternalStore(workExpansion.subscribe,
    () => workExpansion.getSnapshot().has(workId))
  const [opening, setOpening] = useState(false)
  const pendingOpen = useRef<(() => void) | null>(null)

  useLayoutEffect(() => () => pendingOpen.current?.(), [workId])

  const expanded = open || opening
  const sessionId = useActiveSessionId()
  const store = useMessageStore()
  const list = useMessageList()
  const processingId = useStreamProcessingMessageId()
  const isStreaming = processingId && workForMessage(row, processingId)
  const highlightRef = useMessageHighlightRef(message.id)

  const summary = useMemo(
    () =>
      row.combined?.summary
        ?? summarizeWork(row.work, segmentGroupsFor(message, record),
          toolErrors),
    [row, message, record, toolErrors],
  )

  function toggle(event: MouseEvent<HTMLButtonElement>) {
    if (pendingOpen.current) {
      pendingOpen.current()
      pendingOpen.current = null
      setOpening(false)
      return
    }

    const releasePosition = list?.onLayoutChange()
    const mountedRows = getMountedTransitionRows('data-work-id', workId)

    if (open) {
      const keys = collapsibleShellKeys(workId, store.getRows(), {
        getMessage: store.getMessage,
        getMetadata: store.getMessageMetadata,
        jobs: getShellJobs(sessionId),
      })
      toolExpansion.set(keys, false)
    }

    if (open || !mountedRows) {
      workExpansion.setOpen(workId, !open, mountedRows)
      return
    }
    const detailWindow = openingDetailWindow(event.currentTarget)
    if (workExpansion.getTransitions().has(workId)) {
      workExpansion.setOpen(workId, true, mountedRows, detailWindow)
      return
    }

    setOpening(true)
    const finishPending = list?.trackPendingLayout?.()
    const cancelMount = afterHeaderPaint(() => {
      pendingOpen.current = null
      if (!workExpansion.getSnapshot().has(workId)) {
        workExpansion.setOpen(workId, true, mountedRows, detailWindow)
      }
      finishPending?.()
      setOpening(false)
    })
    pendingOpen.current = () => {
      cancelMount()
      finishPending?.()
      releasePosition?.()
    }
  }

  return (
    <Button
      ref={highlightRef}
      data-slot='work-block'
      data-open={expanded}
      variant='plain'
      size={null}
      aria-expanded={expanded}
      aria-label={`${expanded ? 'Collapse' : 'Expand'} work: ${summary.label}`}
      onClick={toggle}
      className='chat-header-focus chat-summary-row text-muted-foreground flex max-w-full items-center justify-start gap-2 text-left text-xs whitespace-normal focus-visible:ring-0'
    >
      <span
        className={cn(
          'min-w-0 wrap-anywhere',
          isStreaming && summary.running && 'text-shimmer',
        )}
      >
        {summary.label}
        {row.work.partial && ' · partially loaded'}
      </span>
      <Accordion.Icon
        aria-hidden
        isExpanded={expanded}
        className='chat-collapsible-chevron shrink-0'
      />
    </Button>
  )
}

/** Schedule mounting after the header can paint, within the same frame interval. */
function afterHeaderPaint(mount: () => void) {
  let task: ReturnType<typeof setTimeout> | undefined
  const frame = requestAnimationFrame(() => {
    task = setTimeout(mount, 0)
  })
  return () => {
    cancelAnimationFrame(frame)
    clearTimeout(task)
  }
}

function openingDetailWindow(header: HTMLElement): DetailWindow {
  const { scrollHeight } = document.documentElement
  const { innerHeight, scrollY } = window
  const atBottom = scrollHeight - innerHeight - scrollY <= 1
  const { bottom } = header.getBoundingClientRect()
  const space = atBottom ? bottom : innerHeight - bottom
  return {
    pixels: Math.max(1, space + TRANSCRIPT_OVERSCAN),
    edge: atBottom ? 'end' : 'start',
  }
}
