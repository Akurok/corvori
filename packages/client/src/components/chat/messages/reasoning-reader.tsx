import { Button } from '@/components/ui'
import { ChevronDownIcon } from '@/components/ui/icons'
import { OverlayScrollArea } from '@/components/ui/overlay-scroll-area'
import { useIsMessageStreaming, useMessageStore } from '@/hooks/chat'
import type { MessageStore } from '@/lib/chat/message-store'
import type { MessageRow } from '@/lib/chat/rows'
import { cn, formatDuration } from '@/lib/utils'
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Virtualizer, type VirtualizerHandle } from 'virtua'

import { HeaderThoughtMenu } from './context-menu/header-thought-menu'
import { useGrowOnly } from './grow-only'
import { type HeaderThought, thoughtKey } from './header-thoughts'
import { useMessageHighlightRef } from './message-highlight-context'
import { ReasoningTimeline } from './reasoning-timeline'
import { SmoothText } from './smooth-text'

type ReaderProps = {
  openKey: string
  row: MessageRow
  thoughts: readonly HeaderThought[]
}

type Bookmark = {
  key: string
  offset: number
  count: number
  cache: VirtualizerHandle['cache']
  following: boolean
}

// The outer virtualizer can evict an open reader. Scope its measurements to the chat.
const bookmarks = new WeakMap<MessageStore, Map<string, Bookmark>>()

const BOTTOM_THRESHOLD = 10

function isAtBottom(view: HTMLElement) {
  const distance = view.scrollHeight - view.clientHeight - view.scrollTop
  return distance <= BOTTOM_THRESHOLD
}

function useReadingPosition({ openKey, thoughts }: ReaderProps) {
  const store = useMessageStore()
  const ref = useRef<VirtualizerHandle>(null)
  const [saved] = useState(() => bookmarks.get(store)?.get(openKey))
  const last = thoughts.at(-1)!
  const processing = useIsMessageStreaming(last.message.id)
  const live = processing || last.part.state === 'streaming'
  const [following, setFollowing] = useState(saved?.following ?? live)
  const latest = useRef({ thoughts, following })
  useLayoutEffect(() => {
    latest.current = { thoughts, following }
  }, [thoughts, following])

  useLayoutEffect(() => {
    const list = ref.current!
    if (saved && !saved.following) {
      const index = latest.current.thoughts.findIndex(item =>
        thoughtKey(item) === saved.key
      )
      if (index >= 0) list.scrollToIndex(index, { offset: saved.offset })
    }
    return () => {
      const items = latest.current.thoughts
      const top = list.scrollOffset
      const index = list.findItemIndex(top)
      if (!items[index]) return
      const positions = bookmarks.get(store) ?? new Map<string, Bookmark>()
      positions.set(openKey, {
        key: thoughtKey(items[index]),
        offset: top - list.getItemOffset(index),
        cache: list.cache,
        count: items.length,
        following: latest.current.following,
      })
      bookmarks.set(store, positions)
    }
  }, [store, openKey, saved])
  return { ref, saved, following, setFollowing }
}

/** Follow measured content growth inside the reader independently of the chat. */
function useReaderViewport(following: boolean, setFollowing: (value: boolean) => void) {
  const pinnedTop = useRef(0)
  const scroll = useRef<HTMLDivElement>(null)
  const [bottom, setBottom] = useState(true)
  const panel = useRef<HTMLDivElement>(null)
  const content = useRef<HTMLDivElement>(null)
  const [overflow, setOverflow] = useState(false)
  const release = useGrowOnly()?.release
  useLayoutEffect(() => {
    const view = scroll.current!
    const box = panel.current!
    const body = content.current!
    let height = 0
    const measure = () => {
      const next = box.clientHeight
      // Compare against the full panel so the timeline cannot cause its own overflow.
      setOverflow(body.offsetHeight > next)
      if (following) {
        view.scrollTop = view.scrollHeight
        pinnedTop.current = view.scrollTop
      }
      setBottom(isAtBottom(view))
      if (next < height) release?.()
      height = next
    }
    const observer = new ResizeObserver(measure)
    observer.observe(view)
    observer.observe(box)
    observer.observe(body)
    measure()
    return () => observer.disconnect()
  }, [following, release])

  function syncScroll(view: HTMLElement) {
    const atBottom = isAtBottom(view)
    // Only pause when the user moves above the last pinned position.
    if (atBottom || view.scrollTop < pinnedTop.current) setFollowing(atBottom)
    setBottom(atBottom)
    return atBottom
  }

  return { panel, content, scroll, overflow, bottom, syncScroll }
}

export function ReasoningReader(props: ReaderProps) {
  const { thoughts, row } = props
  const { ref, saved, following, setFollowing } = useReadingPosition(props)
  const viewport = useReaderViewport(following, setFollowing)
  const { panel, content, scroll, overflow, bottom } = viewport
  const [active, setActive] = useState(0)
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
          onPointerDown={() => {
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
              cache={saved?.count === thoughts.length ? saved.cache : undefined}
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

/** Keep the start of a drag selection mounted as it scrolls out of view. */
function useSelectedThought(scroll: React.RefObject<HTMLElement | null>) {
  const [index, setIndex] = useState<number>()
  useEffect(() => {
    function update() {
      const selection = document.getSelection()
      const element = selection?.anchorNode?.parentElement?.closest<HTMLElement>(
        '[data-thought-index]',
      )
      const inside = element && !selection?.isCollapsed
        && scroll.current?.contains(element)
      setIndex(inside ? Number(element.dataset.thoughtIndex) : undefined)
    }
    document.addEventListener('selectionchange', update)
    return () => document.removeEventListener('selectionchange', update)
  }, [scroll])
  return index === undefined ? undefined : [index]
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
