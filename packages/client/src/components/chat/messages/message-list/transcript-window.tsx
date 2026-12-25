import type { RowTransition } from '@/lib/chat/row-expansion-state'
import type { MessageRow } from '@/lib/chat/rows'
import { createTranscriptVirtualizer, describeTranscriptRows } from '@/lib/chat/transcript-virtualizer'
import { resolveWindowScrollAnchor, type WindowScrollAnchor } from '@/lib/chat/window-scroll-anchor'
import { type ComponentType, type ReactElement, type RefObject, useEffect, useEffectEvent, useImperativeHandle, useLayoutEffect, useMemo, useReducer, useRef, useState } from 'react'
import { flushSync } from 'react-dom'
import type { CustomItemComponentProps, WindowVirtualizerHandle } from 'virtua'
import { UPDATE_SIZE_EVENT, UPDATE_VIRTUAL_STATE } from 'virtua/unstable_core'

import { MessageBackgroundLayer } from './message-background-layer'
import { useMessageList } from './message-list-context'
import { MessageMenuHitArea, useNearbyMessageMenu } from './nearby-message-menu'
import { positionTransitionContent } from './transition-content'

type ItemComponent = ComponentType<CustomItemComponentProps>

type TranscriptWindowProps = {
  ref: RefObject<WindowVirtualizerHandle | null>
  rows: readonly MessageRow[]
  editingRowIndex?: number
  showBackgrounds: boolean
  /** Hints that initial mount will align to the tail, avoiding a top-row mount pass. */
  initialAlignBottom?: boolean
  transitions: ReadonlyMap<string, RowTransition>
  projection: ReadonlyMap<string, RowTransition>
  shift: boolean
  viewport?: RefObject<HTMLDivElement | null>
  scrollAnchors?: WindowScrollAnchor
  item: ItemComponent
  renderRow: (row: MessageRow) => ReactElement
  onResize: () => void
}

/** Renders window-virtualized rows with keyed measurements for detail edits. */
export function TranscriptWindow({
  ref,
  rows,
  editingRowIndex = -1,
  showBackgrounds,
  initialAlignBottom = false,
  transitions,
  projection,
  shift,
  viewport,
  scrollAnchors,
  item,
  renderRow,
  onResize,
}: TranscriptWindowProps) {
  const root = useRef<HTMLDivElement>(null)
  const entries = useMemo(
    () => describeTranscriptRows(rows, projection),
    [rows, projection],
  )
  const [transcript] = useState(() => createTranscriptVirtualizer(entries, !!viewport))
  const { store, driver, layout } = transcript
  transcript.update(entries, shift, editingRowIndex)
  const [version, rerender] = useReducer(
    store.$getStateVersion,
    undefined,
    store.$getStateVersion,
  )
  const reportResize = useEffectEvent(onResize)
  const onRowsMeasured = useMessageList()?.onRowsMeasured
  const [restoredViewport, setRestoredViewport] = useState<
    { storeOffset: number; start: number }
  >()
  const forwardNearbyMenu = useNearbyMessageMenu()
  const totalSize = store.$getTotalSize()

  useLayoutEffect(() => {
    store.$subscribe(UPDATE_VIRTUAL_STATE, (sync) => {
      if (sync) flushSync(rerender)
      else rerender()
    })
    store.$subscribe(UPDATE_SIZE_EVENT, () => reportResize())
    driver.$observe(root.current!, viewport?.current ?? undefined)
    return () => {
      store.$dispose()
      driver.$dispose()
    }
  }, [driver, store, viewport])

  useLayoutEffect(() => {
    driver.$effect()
  }, [driver, version])

  useLayoutEffect(() => {
    if (!onRowsMeasured) return
    const previousOffset = window.scrollY
    onRowsMeasured()
    if (window.scrollY === previousOffset) return

    // A bottom hold can move the viewport before the browser emits scroll.
    setRestoredViewport({
      storeOffset: store.$getScrollOffset(),
      start: -root.current!.getBoundingClientRect().top,
    })
  }, [onRowsMeasured, store, totalSize])

  useLayoutEffect(() => {
    if (transitions.size) positionTransitionContent(root.current!, transitions)
  })

  useImperativeHandle(
    ref,
    () => ({
      get cache() {
        return layout.$snapshot()
      },
      get scrollOffset() {
        return store.$getScrollOffset()
      },
      get viewportSize() {
        return store.$getViewportSize()
      },
      findItemIndex: (offset) => layout.$findIndex(offset - store.$getStartSpacerSize()),
      getItemOffset: store.$getItemOffset,
      getItemSize: layout.$getItemSize,
      scrollToIndex: driver.$scroll,
    }),
    [driver, layout, store],
  )

  const hasRestoredViewport = restoredViewport?.storeOffset === store.$getScrollOffset()
  if (restoredViewport && !hasRestoredViewport) setRestoredViewport(undefined)
  const useInitialTail = !hasRestoredViewport
    && initialAlignBottom
    && store.$getScrollOffset() === 0
  const fallbackViewportSize = store.$getViewportSize()
    || (typeof window !== 'undefined' ? window.innerHeight : 0)
  const initialStart = useInitialTail
    ? Math.max(0, totalSize - fallbackViewportSize)
    : undefined
  const visibleIndices = transcript.visibleIndices(
    entries,
    hasRestoredViewport ? restoredViewport?.start : initialStart,
    useInitialTail ? fallbackViewportSize : undefined,
  )
  const editingRowKey = rows[editingRowIndex]?.key
  const editOutsideRange = editingRowKey !== undefined
    && !visibleIndices.includes(editingRowIndex)
  const [mountedEditKey, setMountedEditKey] = useState<string>()
  const keepEditorMounted = editingRowKey === mountedEditKey
  // Let an offscreen edit scroll into range before the editor holds the layout.
  const nextMountedEditKey = editOutsideRange && !keepEditorMounted
    ? undefined
    : editingRowKey
  if (nextMountedEditKey !== mountedEditKey) {
    setMountedEditKey(nextMountedEditKey)
  }

  const revealEditor = useEffectEvent(() => {
    if (editOutsideRange) driver.$scroll(editingRowIndex, { align: 'nearest' })
  })
  useEffect(() => {
    if (editingRowKey) revealEditor()
  }, [editingRowKey])

  // Keep visible content mounted while pagination corrects estimated offsets.
  const anchoredIndices = useMemo(
    () =>
      scrollAnchors?.flatMap((anchor) => {
        const retained = resolveWindowScrollAnchor([anchor], rows)
        return retained ? [retained.index] : []
      }) ?? [],
    [scrollAnchors, rows],
  )
  const pinnedIndices = editOutsideRange && keepEditorMounted
    ? [...anchoredIndices, editingRowIndex]
    : anchoredIndices
  const renderedIndices = pinnedIndices.length
    ? [...new Set([...visibleIndices, ...pinnedIndices])].sort((a, b) => a - b)
    : visibleIndices

  return (
    <div
      ref={root}
      data-slot='transcript-window'
      onContextMenu={forwardNearbyMenu}
      onMouseDown={forwardNearbyMenu}
      style={{
        contain: 'size style',
        overflowAnchor: 'none',
        flex: 'none',
        position: 'relative',
        width: '100%',
        height: totalSize,
        // The clipped content must not contribute overflow to window scrolling.
        overflowY: transitions.size ? 'clip' : undefined,
        pointerEvents: store.$isScrolling() ? 'none' : undefined,
      }}
    >
      <MessageMenuHitArea />
      <MessageBackgroundLayer
        root={root}
        layoutVersion={version}
        showBackgrounds={showBackgrounds}
        rows={rows}
        visibleIndices={visibleIndices}
        getOffset={store.$getItemOffset}
        getSize={layout.$getItemSize}
      />
      {renderedIndices.map((index) => (
        <TranscriptItem
          key={rows[index]!.key}
          item={item}
          index={index}
          top={store.$getItemOffset(index)}
          hidden={layout.$isSizeEqual(index)}
          observe={driver.$observeItem}
        >
          {renderRow(rows[index]!)}
        </TranscriptItem>
      ))}
    </div>
  )
}

type TranscriptItemProps = {
  item: ItemComponent
  index: number
  top: number
  hidden: boolean
  observe: ReturnType<typeof createTranscriptVirtualizer>['driver']['$observeItem']
  children: ReactElement
}

function TranscriptItem({
  item: Item,
  index,
  top,
  hidden,
  observe,
  children,
}: TranscriptItemProps) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => observe(ref.current!, index), [observe, index])

  return (
    <Item
      ref={ref}
      index={index}
      style={{
        contain: 'layout style',
        position: 'absolute',
        width: '100%',
        left: 0,
        top,
        visibility: hidden ? 'hidden' : undefined,
      }}
    >
      {children}
    </Item>
  )
}
