import { toolBlockKey, toolExpansion } from '@/lib/chat/tool-expansion'
import { type ReactNode, type RefObject, useCallback, useLayoutEffect, useMemo, useReducer, useRef, useState, useSyncExternalStore } from 'react'
import { createListLayout } from 'virtua/unstable_core'

import { useGrowOnly } from '../grow-only'
import { ToolList, ToolListItem } from './tool-list'

type ToolListEntry = { toolCallId: string }

type WindowedToolListProps<T> = {
  items: readonly T[]
  messageId: string
  renderItem: (item: T) => ReactNode
  isActionable?: (item: T) => boolean
  itemHeight: number
  className?: string
}

type Layout = ReturnType<typeof createListLayout>

type ItemRange = readonly [first: number, last: number]

export const TOOL_LIST_WINDOW_THRESHOLD = 48
const OVERSCAN = 120

export function WindowedToolList<T extends ToolListEntry>(
  props: WindowedToolListProps<T>,
) {
  const { items, renderItem, className } = props
  if (items.length <= TOOL_LIST_WINDOW_THRESHOLD) {
    return (
      <ToolList className={className}>
        {items.map((item) => (
          <ToolListItem
            key={item.toolCallId}
            data-tool-call-id={item.toolCallId}
          >
            {renderItem(item)}
          </ToolListItem>
        ))}
      </ToolList>
    )
  }
  return <ViewportToolList {...props} />
}

/** Reserves the whole list in its transcript row and mounts nearby items. */
function ViewportToolList<T extends ToolListEntry>({
  items,
  messageId,
  renderItem,
  isActionable,
  itemHeight,
  className,
}: WindowedToolListProps<T>) {
  const root = useRef<HTMLUListElement>(null)
  const layout = useMemo(
    () => createListLayout(items.length, itemHeight),
    [items, itemHeight],
  )
  const [focused, setFocused] = useState<number>()
  const [range, observe] = useViewportItems(root, layout)
  const pinned = usePinnedItems({ items, messageId, isActionable })
  const visible = new Set(pinned)

  if (focused !== undefined) visible.add(focused)
  for (let index = range[0]; index <= range[1]; index++) visible.add(index)

  return (
    <ToolList
      ref={root}
      className={className}
      style={{ position: 'relative', height: layout.$getTotalSize() }}
      onFocusCapture={(event) => {
        const index = event.target.closest<HTMLElement>(
          '[data-tool-list-index]',
        )
          ?.dataset.toolListIndex
        if (index !== undefined) setFocused(Number(index))
      }}
      onBlurCapture={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) {
          setFocused(undefined)
        }
      }}
    >
      {[...visible].sort((a, b) => a - b).map((index) => {
        const item = items[index]
        return item && (
          <ToolListItem
            key={item.toolCallId}
            data-tool-list-index={index}
            data-tool-list-last={index === items.length - 1}
            data-tool-call-id={item.toolCallId}
            aria-posinset={index + 1}
            aria-setsize={items.length}
            ref={observe}
            style={{
              position: 'absolute',
              insetInline: 'var(--tool-list-indent) 0',
              top: layout.$getItemOffset(index),
            }}
          >
            {renderItem(item)}
          </ToolListItem>
        )
      })}
    </ToolList>
  )
}

type PinnedItems<T> = Pick<
  WindowedToolListProps<T>,
  'items' | 'messageId' | 'isActionable'
>

function usePinnedItems<T extends ToolListEntry>({
  items,
  messageId,
  isActionable,
}: PinnedItems<T>) {
  const getSnapshot = useMemo(
    () => createPinnedItemsSnapshot({ items, messageId, isActionable }),
    [items, messageId, isActionable],
  )
  return useSyncExternalStore(toolExpansion.subscribe, getSnapshot)
}

/** Reuses the pinned set while expansion changes affect only other lists. */
function createPinnedItemsSnapshot<T extends ToolListEntry>({
  items,
  messageId,
  isActionable,
}: PinnedItems<T>) {
  const actionable = new Set<number>()
  const byKey = new Map<string, number>()

  items.forEach((item, index) => {
    byKey.set(toolBlockKey(messageId, item.toolCallId), index)
    if (isActionable?.(item)) actionable.add(index)
  })

  let pinned = actionable
  let previous: ReadonlySet<string> | undefined

  return () => {
    const open = toolExpansion.getOpenKeys()
    if (open === previous) return pinned
    previous = open
    const next = new Set(actionable)
    for (const key of open) {
      const index = byKey.get(key)
      if (index !== undefined) next.add(index)
    }
    if (next.size !== pinned.size || [...next].some((i) => !pinned.has(i))) {
      pinned = next
    }
    return pinned
  }
}

function useViewportItems(
  root: RefObject<HTMLUListElement | null>,
  layout: Layout,
) {
  const release = useGrowOnly()?.release
  const observer = useRef<ResizeObserver>(null)
  const mounted = useRef(new Set<HTMLLIElement>())
  const [range, setRange] = useState<ItemRange>([0, 0])
  const [, refresh] = useReducer((version: number) => version + 1, 0)

  const observe = useCallback((item: HTMLLIElement | null) => {
    if (!item) return
    mounted.current.add(item)
    observer.current?.observe(item)
    return () => {
      mounted.current.delete(item)
      observer.current?.unobserve(item)
    }
  }, [])

  useLayoutEffect(() => {
    const list = root.current!
    let frame = 0

    function updateRange() {
      frame = 0
      const { top } = list.getBoundingClientRect()
      const start = layout.$findIndex(Math.max(0, -top - OVERSCAN))
      const end = layout.$findIndex(Math.max(0, innerHeight - top + OVERSCAN))
      setRange((last) =>
        last[0] === start && last[1] === end ? last : [start, end]
      )
    }

    function schedule() {
      if (!frame) frame = requestAnimationFrame(updateRange)
    }

    const positionObserver = new ResizeObserver(schedule)
    const transcript = list.closest('[data-slot="transcript-window"]')
    if (transcript) positionObserver.observe(transcript)

    observer.current = new ResizeObserver((entries) => {
      const gap = Number.parseFloat(getComputedStyle(list).rowGap) || 0
      const measured = entries.flatMap(({ target, borderBoxSize }) => {
        const index = Number((target as HTMLElement).dataset.toolListIndex)
        const height = borderBoxSize[0]!.blockSize
        const size = height + (index === layout.$getLength() - 1 ? 0 : gap)
        if (layout.$getItemSize(index) === size) return []
        return [[index, size] as const]
      })
      if (!measured.length) return
      const before = layout.$getTotalSize()
      layout.$setItemSizes(measured, innerHeight)
      if (layout.$getTotalSize() < before) release?.()
      refresh()
      schedule()
    })

    for (const item of mounted.current) observer.current.observe(item)
    window.addEventListener('scroll', schedule, { passive: true })
    window.addEventListener('resize', schedule)
    updateRange()

    return () => {
      observer.current?.disconnect()
      observer.current = null
      positionObserver.disconnect()
      cancelAnimationFrame(frame)
      window.removeEventListener('scroll', schedule)
      window.removeEventListener('resize', schedule)
    }
  }, [layout, release, root])

  return [range, observe] as const
}
