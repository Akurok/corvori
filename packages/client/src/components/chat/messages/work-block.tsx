import { FadingText } from '@/components/ui/fading-text'
import { useMessageStore } from '@/hooks/chat/messages'
import { useActiveSessionId } from '@/hooks/chat/session'
import { useSmoothedText } from '@/hooks/chat/smoothed-text'
import { useStreamProcessingMessageId, useStreamRawStatus } from '@/hooks/chat/stream'
import { useWorkDescription } from '@/hooks/chat/work-description'
import type { MessageRecord } from '@/lib/chat'
import { activeWorkSource } from '@/lib/chat/adjacent-work'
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

import { CollapsibleTrigger } from './collapsible-block'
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
  const streamStatus = useStreamRawStatus()
  const active = activeWorkSource(row, processingId)
  const highlightRef = useMessageHighlightRef(message.id)

  const summary = useMemo(
    () =>
      row.combined?.summary
        ?? summarizeWork(message.id, row.work, segmentGroupsFor(message, record),
          toolErrors),
    [row, message, record, toolErrors],
  )

  const { label, labelRef, fading, revealing } = useWorkDescription(workId, summary,
    active && {
      messageId: active.messageId,
      firstSegment: active.work.groups[0]?.segmentIndex ?? 0,
      lastSegment: active.work.groups.at(-1)?.segmentIndex ?? 0,
    })

  const suffix = row.work.partial ? ' · partially loaded' : ''
  const labelText = label + suffix
  const turnInProgress = streamStatus === 'streaming' || streamStatus === 'retrying'
  const shimmer = Boolean(active && (turnInProgress || summary.running))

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
    <CollapsibleTrigger
      ref={highlightRef}
      data-slot='work-block'
      data-open={expanded}
      isOpen={expanded}
      aria-label={`${expanded ? 'Collapse' : 'Expand'} work: ${labelText}`}
      onClick={toggle}
      className='chat-summary-row bg-m3-surface-container-low -mx-1 rounded-lg border'
      labelRef={labelRef}
      labelClassName={cn(
        'px-1 motion-safe:transition-opacity motion-safe:ease-linear',
        shimmer && !revealing && 'motion-safe:text-shimmer',
        fading
          ? 'motion-safe:opacity-0 motion-safe:duration-180'
          : 'motion-safe:duration-260',
        revealing && 'motion-safe:starting:opacity-0',
      )}
      label={revealing
        ? <RevealingLabel key={label} text={label} suffix={suffix} shimmer={shimmer} />
        : labelText}
    />
  )
}

type RevealingLabelProps = {
  text: string
  suffix: string
  shimmer: boolean
}

function RevealingLabel({ text, suffix, shimmer }: RevealingLabelProps) {
  const display = useSmoothedText(text, true, {
    initialText: '',
    maxDurationMs: 850,
    msPerCharacter: 26,
  })
  const revealInProgress = display.text !== text || display.reveals.length > 0
  const shimmerClass = revealInProgress
    ? 'text-reveal-shimmer'
    : shimmer && 'text-shimmer-from-end'

  // Reserve the final label width so the chevron stays in place during the reveal.
  return (
    <span
      aria-hidden='true'
      data-label={text + suffix}
      className='relative block truncate before:invisible before:content-[attr(data-label)]'
    >
      <span className='absolute inset-0 truncate'>
        <span className={shimmerClass || undefined}>
          <FadingText {...display} />
        </span>
        {suffix}
      </span>
    </span>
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
