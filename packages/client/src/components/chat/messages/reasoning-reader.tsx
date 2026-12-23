import { Button } from '@/components/ui'
import { ChevronDownIcon } from '@/components/ui/icons'
import { OverlayScrollArea } from '@/components/ui/overlay-scroll-area'
import type { MessageRow } from '@/lib/chat/rows'
import { cn, formatDuration } from '@/lib/utils'
import { useCallback, useRef, useState } from 'react'
import { Virtualizer } from 'virtua'

import { HeaderThoughtMenu } from './context-menu/header-thought-menu'
import { type HeaderThought, thoughtKey } from './header-thoughts'
import { useMessageHighlightRef } from './message-highlight-context'
import { ReasoningTimeline } from './reasoning-timeline'
import { SmoothText } from './smooth-text'
import { useReaderViewport, useReadingPosition, useSelectedThought } from './use-reasoning-reader'

type ReaderProps = {
  openKey: string
  open: boolean
  row: MessageRow
  thoughts: readonly HeaderThought[]
}

export function ReasoningReader(props: ReaderProps) {
  const { thoughts, row } = props
  const { ref, initialCache, initialActive, following, setFollowing } =
    useReadingPosition(props)
  const viewport = useReaderViewport(following, setFollowing)
  const { panel, content, scroll, overflow, bottom } = viewport
  const [active, setActive] = useState(initialActive)
  const last = thoughts.length - 1
  const selected = useRef<number | null>(null)
  const selection = useSelectedThought(scroll)
  const multiple = thoughts.length > 1

  function sync() {
    const list = ref.current
    const view = scroll.current
    if (!list || !view) return
    const atBottom = viewport.syncScroll(view)
    if (atBottom && selected.current === last) selected.current = null
    const index = atBottom ? last : list.findItemIndex(view.scrollTop + 1)
    setActive(selected.current ?? index)
  }

  const jump = useCallback((index: number) => {
    setFollowing(false)
    selected.current = index
    setActive(index)
    ref.current?.scrollToIndex(index)
  }, [setFollowing, ref])

  function followLatest() {
    selected.current = null
    setFollowing(true)
  }

  const isolate = (event: React.SyntheticEvent) => {
    if (overflow) event.stopPropagation()
    selected.current = null
  }

  return (
    <div className={cn('relative mt-3', row.summary && 'border-border border-b pb-3')}>
      <div ref={panel} className='flex max-h-[min(20rem,45dvh)] flex-col'>
        {overflow && multiple && (
          <ReasoningTimeline
            thoughts={thoughts}
            active={Math.min(active, last)}
            jump={jump}
          />
        )}
        <OverlayScrollArea
          ref={scroll}
          data-slot='reasoning-reader'
          role='region'
          aria-label='Reasoning'
          tabIndex={overflow ? 0 : undefined}
          className={cn(
            '[overflow-anchor:none]',
            overflow && 'overscroll-contain',
          )}
          onWheel={isolate}
          onTouchMove={isolate}
          // Capture-phase catches OverlayScrollbar thumb drags, which stop bubbling.
          onPointerDownCapture={() => {
            selected.current = null
          }}
          onKeyDown={() => {
            selected.current = null
          }}
          onScroll={sync}
        >
          <div ref={content}>
            <Virtualizer
              ref={ref}
              data={thoughts}
              scrollRef={scroll}
              itemSize={56}
              cache={initialCache}
              keepMounted={selection}
            >
              {(thought, index) => (
                <ThoughtItem
                  key={thoughtKey(thought)}
                  row={row}
                  thought={thought}
                  index={index}
                  multiple={multiple}
                  active={overflow && index === active}
                />
              )}
            </Virtualizer>
          </div>
        </OverlayScrollArea>
      </div>
      {overflow && !bottom && (
        <div className='absolute right-5 bottom-2 z-10'>
          <Button
            variant='outline'
            size='icon-sm'
            aria-label='Scroll reasoning to bottom'
            onClick={followLatest}
          >
            <ChevronDownIcon />
          </Button>
        </div>
      )}
    </div>
  )
}

type ThoughtProps = {
  row: MessageRow
  thought: HeaderThought
  index: number
  multiple: boolean
  active: boolean
}

function ThoughtItem({ row, thought, index, multiple, active }: ThoughtProps) {
  const contentRef = useRef<HTMLDivElement>(null)
  const separate = multiple || row.summary
  const highlightRef = useMessageHighlightRef(separate
    ? {
      messageId: thought.message.id,
      segmentIndex: thought.segmentIndex,
      groupIndex: thought.groupIndex,
      surface: 'thought',
    }
    : null)
  const { part } = thought
  const streaming = part.state === 'streaming'
  return (
    <HeaderThoughtMenu
      {...thought}
      row={row}
      contentRef={contentRef}
      surface={separate ? 'thought' : 'header'}
    >
      <div
        ref={highlightRef}
        data-thought-index={index}
        className={cn(multiple && 'min-h-14 py-3',
          index > 0 && 'border-border/50 border-t')}
      >
        {multiple && (
          <div
            className={cn(
              'text-muted-foreground mb-1 flex items-center gap-2 text-xs tabular-nums',
              active && 'text-primary',
            )}
          >
            <span className='size-1.5 rounded-full bg-current' />
            Thought {index + 1}
            <span
              className={cn('text-muted-foreground ml-auto', streaming && 'text-shimmer')}
            >
              {streaming
                ? 'Thinking…'
                : part.duration
                ? formatDuration(part.duration)
                : null}
            </span>
          </div>
        )}
        <div
          ref={contentRef}
          data-slot='reasoning-content'
          className='wrap-anywhere whitespace-pre-wrap opacity-70 select-text'
          style={{
            fontFamily: 'var(--chat-font-family)',
            fontSize: 'var(--chat-font-size)',
          }}
        >
          <SmoothText part={part} />
        </div>
      </div>
    </HeaderThoughtMenu>
  )
}
