import { useIsMessageStreaming, useMessageStore } from '@/hooks/chat'
import type { MessageStore } from '@/lib/chat/message-store'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type { VirtualizerHandle } from 'virtua'

import { useGrowOnly } from './grow-only'
import { type HeaderThought, thoughtKey } from './header-thoughts'

type Bookmark = {
  key: string
  offset: number
  count: number
  lastLength: number
  viewportWidth: number
  cache: VirtualizerHandle['cache']
  following: boolean
}

type ReadingPositionOptions = {
  openKey: string
  open: boolean
  thoughts: readonly HeaderThought[]
}

// The outer virtualizer can evict an open reader. Scope its measurements to the chat.
const bookmarks = new WeakMap<MessageStore, Map<string, Bookmark>>()

const BOTTOM_THRESHOLD = 10

function isAtBottom(view: HTMLElement) {
  const distance = view.scrollHeight - view.clientHeight - view.scrollTop
  return distance <= BOTTOM_THRESHOLD
}

function findThoughtIndex(thoughts: readonly HeaderThought[], key: string) {
  return thoughts.findIndex((item) => thoughtKey(item) === key)
}

/** Tracks reading position and restores it if the outer virtualizer evicts an open reader. */
export function useReadingPosition(
  { openKey, open, thoughts }: ReadingPositionOptions,
) {
  const store = useMessageStore()
  const ref = useRef<VirtualizerHandle>(null)
  const [saved] = useState(() => bookmarks.get(store)?.get(openKey))
  const last = thoughts.at(-1)!
  const processing = useIsMessageStreaming(last.message.id)
  const live = processing || last.part.state === 'streaming'
  const [following, setFollowing] = useState(saved?.following ?? live)
  const latest = useRef({ thoughts, following, open })
  useLayoutEffect(() => {
    latest.current = { thoughts, following, open }
  }, [thoughts, following, open])

  const savedIndex = saved && !saved.following
    ? findThoughtIndex(thoughts, saved.key)
    : -1
  const initialActive = following
    ? thoughts.length - 1
    : savedIndex >= 0
    ? savedIndex
    : 0
  const cacheValid = saved
    && saved.count === thoughts.length
    && saved.lastLength === last.part.text.length
    && saved.viewportWidth === window.innerWidth
  const initialCache = cacheValid ? saved.cache : undefined

  useLayoutEffect(() => {
    const list = ref.current!
    if (saved && !saved.following) {
      const index = findThoughtIndex(latest.current.thoughts, saved.key)
      if (index >= 0) list.scrollToIndex(index, { offset: saved.offset })
    }
    return () => {
      // Explicit collapse resets reading position; eviction while open preserves it.
      if (!latest.current.open) {
        bookmarks.get(store)?.delete(openKey)
        return
      }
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
        lastLength: items.at(-1)!.part.text.length,
        viewportWidth: window.innerWidth,
        following: latest.current.following,
      })
      bookmarks.set(store, positions)
    }
  }, [store, openKey, saved])

  return { ref, initialCache, initialActive, following, setFollowing }
}

/** Follow measured content growth inside the reader independently of the chat. */
export function useReaderViewport(
  following: boolean,
  setFollowing: (value: boolean) => void,
) {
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

/** Keep the start of a drag selection mounted as it scrolls out of view. */
export function useSelectedThought(scroll: React.RefObject<HTMLElement | null>) {
  const [index, setIndex] = useState<number>()
  useEffect(() => {
    function update() {
      const selection = document.getSelection()
      const element = selection?.anchorNode?.parentElement?.closest<HTMLElement>(
        '[data-thought-index]',
      )
      const inside = element
        && !selection?.isCollapsed
        && scroll.current?.contains(element)
      setIndex(inside ? Number(element.dataset.thoughtIndex) : undefined)
    }
    document.addEventListener('selectionchange', update)
    return () => document.removeEventListener('selectionchange', update)
  }, [scroll])
  return index === undefined ? undefined : [index]
}
