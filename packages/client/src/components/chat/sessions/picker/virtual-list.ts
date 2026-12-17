import type { PickerItemPreferences } from '@cv/convex/validators/userCategories'
import { type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'

import type { PickerEntry, PickerGroup } from './groups'
import type { PickerListState } from './list-position'

const HEADER_ESTIMATE = 28
const AGENT_ROW_ESTIMATE = 40
const MODEL_ROW_ESTIMATE = 48
const SUBTITLE_ROW_ESTIMATE = 54
const SECTION_BOTTOM_PADDING = 4
const DEFAULT_VIEWPORT_HEIGHT = 320
const OVERSCAN_PX = 180

export type VirtualHeaderRow = {
  kind: 'header'
  key: string
  group: PickerGroup
  estimate: number
}

export type VirtualEntryRow = {
  kind: 'entry'
  key: string
  group: PickerGroup
  entry: PickerEntry
  preference?: PickerItemPreferences
  subtitle?: string
  isLastInGroup: boolean
  estimate: number
}

export type VirtualPickerRow = VirtualHeaderRow | VirtualEntryRow

export type VirtualSectionSlice = {
  group: PickerGroup
  header?: VirtualHeaderRow
  rows: VirtualEntryRow[]
}

export type VirtualRange = {
  start: number
  end: number
}

/** Flattens picker groups into measurable header and entry rows. */
export function flattenPickerGroups(groups: PickerGroup[]): VirtualPickerRow[] {
  const rows: VirtualPickerRow[] = []
  for (const group of groups) {
    rows.push({
      kind: 'header',
      key: `h:${group.id}`,
      group,
      estimate: HEADER_ESTIMATE,
    })
    const last = group.entries.length - 1
    for (let index = 0; index < group.entries.length; index++) {
      const { entry, preference, subtitle } = group.entries[index]!
      const isLastInGroup = index === last
      const baseHeight = subtitle
        ? SUBTITLE_ROW_ESTIMATE
        : entry.identity.kind === 'model'
        ? MODEL_ROW_ESTIMATE
        : AGENT_ROW_ESTIMATE
      rows.push({
        kind: 'entry',
        key: `r:${group.id}:${entry.identity.ref}`,
        group,
        entry,
        preference,
        subtitle,
        isLastInGroup,
        estimate: baseHeight + (isLastInGroup ? SECTION_BOTTOM_PADDING : 0),
      })
    }
  }
  return rows
}

/** Builds cumulative top offsets from measured heights with per-row estimates. */
export function buildRowOffsets(
  rows: readonly VirtualPickerRow[],
  measured: ReadonlyMap<string, number>,
): number[] {
  const offsets = new Array<number>(rows.length + 1)
  offsets[0] = 0
  for (let index = 0; index < rows.length; index++) {
    const row = rows[index]!
    offsets[index + 1] = offsets[index]! + (measured.get(row.key) ?? row.estimate)
  }
  return offsets
}

/** Finds the visible inclusive index window for the current scroll viewport. */
export function computeVirtualRange(
  offsets: readonly number[],
  scrollTop: number,
  viewportHeight: number,
  overscan = OVERSCAN_PX,
): VirtualRange {
  const count = offsets.length - 1
  if (count <= 0) return { start: 0, end: -1 }
  const top = Math.max(0, scrollTop - overscan)
  const bottom = scrollTop + Math.max(viewportHeight, DEFAULT_VIEWPORT_HEIGHT) + overscan
  const start = findStartIndex(offsets, count, top)
  const end = findEndIndex(offsets, count, bottom)
  return { start, end: Math.max(start, end) }
}

/** Computes the initial scroll top needed to reveal the selected entry row. */
export function revealScrollTop(
  offsets: readonly number[],
  index: number,
  currentTop: number,
  viewportHeight: number,
): number {
  if (index < 0 || index >= offsets.length - 1) return currentTop
  const top = offsets[index]!
  const bottom = offsets[index + 1]!
  const viewport = Math.max(viewportHeight, DEFAULT_VIEWPORT_HEIGHT)
  if (top < currentTop) return top
  if (bottom > currentTop + viewport) return Math.max(0, bottom - viewport)
  return currentTop
}

/** Regroups a contiguous slice of virtual rows into landmark sections. */
export function sliceVisibleSections(
  rows: readonly VirtualPickerRow[],
  range: VirtualRange,
): VirtualSectionSlice[] {
  if (range.end < range.start || rows.length === 0) return []
  const sections: VirtualSectionSlice[] = []
  const lastIndex = Math.min(range.end, rows.length - 1)
  for (let index = Math.max(0, range.start); index <= lastIndex; index++) {
    const row = rows[index]!
    let section = sections.at(-1)
    if (!section || section.group.id !== row.group.id) {
      section = { group: row.group, rows: [] }
      sections.push(section)
    }
    if (row.kind === 'header') section.header = row
    else section.rows.push(row)
  }
  return sections
}

function findStartIndex(offsets: readonly number[], count: number, target: number) {
  let low = 0
  let high = count - 1
  while (low < high) {
    const mid = (low + high + 1) >> 1
    if (offsets[mid]! <= target) low = mid
    else high = mid - 1
  }
  return low
}

function findEndIndex(offsets: readonly number[], count: number, target: number) {
  let low = 0
  let high = count - 1
  while (low < high) {
    const mid = (low + high) >> 1
    if (offsets[mid + 1]! >= target) high = mid
    else low = mid + 1
  }
  return low
}

type RowObserverInput = {
  listRef: RefObject<HTMLDivElement | null>
  rowsRef: RefObject<readonly VirtualPickerRow[]>
  offsetsRef: RefObject<readonly number[]>
  getPosition: PickerListState['getPosition']
}

function useRowHeightObserver({
  listRef,
  rowsRef,
  offsetsRef,
  getPosition,
}: RowObserverInput) {
  const [measured, setMeasured] = useState<ReadonlyMap<string, number>>(() => new Map())
  const measuredRef = useRef(measured)
  const nodesRef = useRef(new Set<HTMLDivElement>())
  const observerRef = useRef<ResizeObserver | null>(null)

  useEffect(() => {
    if (typeof ResizeObserver === 'undefined') return
    const observer = new ResizeObserver((entries) => {
      const next = new Map(measuredRef.current)
      let changed = false
      let scrollDelta = 0
      const list = listRef.current
      const currentTop = list?.scrollTop ?? 0

      for (const entry of entries) {
        const key = (entry.target as HTMLElement).dataset.virtualKey
        if (!key) continue
        const nextHeight = entry.borderBoxSize?.[0]?.blockSize
          ?? (entry.target as HTMLElement).offsetHeight
        if (nextHeight <= 0) continue
        const prev = next.get(key)
        const rowIndex = rowsRef.current.findIndex((row) => row.key === key)
        const oldHeight = prev ?? rowsRef.current[rowIndex]?.estimate
        if (oldHeight !== undefined && Math.abs(oldHeight - nextHeight) < 0.5) {
          continue
        }
        if (rowIndex >= 0 && oldHeight !== undefined) {
          const oldBottom = (offsetsRef.current[rowIndex] ?? 0) + oldHeight
          if (list && oldBottom <= currentTop && getPosition().interacted) {
            scrollDelta += nextHeight - oldHeight
          }
        }
        next.set(key, nextHeight)
        changed = true
      }

      if (list && Math.abs(scrollDelta) >= 0.5) {
        list.scrollTop = Math.max(0, list.scrollTop + scrollDelta)
      }
      if (changed) {
        measuredRef.current = next
        setMeasured(next)
      }
    })
    observerRef.current = observer
    for (const node of nodesRef.current) observer.observe(node)
    return () => {
      observer.disconnect()
      observerRef.current = null
    }
  }, [getPosition, listRef, offsetsRef, rowsRef])

  const measureRef = useCallback((element: HTMLDivElement | null) => {
    if (!element) return
    nodesRef.current.add(element)
    observerRef.current?.observe(element)
    return () => {
      nodesRef.current.delete(element)
      observerRef.current?.unobserve(element)
    }
  }, [])

  return { measured, measureRef }
}

type UseVirtualPickerListOptions = {
  groups: PickerGroup[]
  selected?: string
  pinnedRef?: string
  state: PickerListState
  visible: boolean
  loading: boolean
  selectionReady: boolean
}

/** Virtualizes grouped picker rows while preserving scroll and selection reveal. */
export function useVirtualPickerList({
  groups,
  selected,
  pinnedRef,
  state,
  visible,
  loading,
  selectionReady,
}: UseVirtualPickerListOptions) {
  const listRef = useRef<HTMLDivElement>(null)
  const restored = useRef<HTMLDivElement | null>(null)
  const lastResetVersion = useRef(state.resetVersion)
  const [viewportHeight, setViewportHeight] = useState(DEFAULT_VIEWPORT_HEIGHT)
  const [scrollTop, setScrollTop] = useState(0)
  const [settled, setSettled] = useState(false)
  const { getPosition, updatePosition, resetVersion } = state
  const [trackedReset, setTrackedReset] = useState(resetVersion)
  if (trackedReset !== resetVersion) {
    setTrackedReset(resetVersion)
    setScrollTop(0)
    setSettled(false)
  }

  const rows = useMemo(() => flattenPickerGroups(groups), [groups])
  const selectedIndex = useMemo(
    () =>
      selected
        ? rows.findIndex((row) =>
          row.kind === 'entry' && row.entry.identity.ref === selected
        )
        : -1,
    [rows, selected],
  )
  const pinnedIndex = useMemo(
    () =>
      pinnedRef
        ? rows.findIndex((row) =>
          row.kind === 'entry' && row.entry.identity.ref === pinnedRef
        )
        : -1,
    [rows, pinnedRef],
  )

  const rowsRef = useRef<readonly VirtualPickerRow[]>(rows)
  const offsetsRef = useRef<readonly number[]>([0])
  const { measured, measureRef } = useRowHeightObserver({
    listRef,
    rowsRef,
    offsetsRef,
    getPosition,
  })
  const offsets = useMemo(() => buildRowOffsets(rows, measured), [measured, rows])

  const initialTop = useMemo(() => {
    if (settled) return scrollTop
    if (visible && !loading && selectionReady && selectedIndex >= 0) {
      return revealScrollTop(offsets, selectedIndex, 0, viewportHeight)
    }
    return 0
  }, [
    loading,
    offsets,
    scrollTop,
    selectedIndex,
    selectionReady,
    settled,
    viewportHeight,
    visible,
  ])

  const range = useMemo(() => {
    const computed = computeVirtualRange(offsets, initialTop, viewportHeight)
    if (computed.end < computed.start) return computed
    let { start, end } = computed
    if (pinnedIndex >= 0) {
      start = Math.min(start, pinnedIndex)
      end = Math.max(end, pinnedIndex)
    }
    return { start, end }
  }, [initialTop, offsets, pinnedIndex, viewportHeight])

  const rangeRef = useRef(range)
  const viewportRef = useRef(viewportHeight)
  useLayoutEffect(() => {
    rangeRef.current = range
    offsetsRef.current = offsets
    viewportRef.current = viewportHeight
    rowsRef.current = rows
  })

  useLayoutEffect(() => {
    if (lastResetVersion.current !== resetVersion) {
      lastResetVersion.current = resetVersion
      restored.current = null
    }
    const list = listRef.current
    if (!list || !visible || loading) return
    const measuredViewport = list.clientHeight
    if (measuredViewport > 0 && Math.abs(measuredViewport - viewportRef.current) >= 1) {
      setViewportHeight(measuredViewport)
    }
    const position = getPosition()
    if (restored.current !== list) {
      list.scrollTop = position.top
      restored.current = list
    }
    if (selectionReady && !position.revealed && !position.interacted) {
      revealSelection(list, offsetsRef.current, selectedIndex, measuredViewport)
    }
    const nextTop = list.scrollTop
    setScrollTop((prev) => (prev === nextTop ? prev : nextTop))
    setSettled(true)
    updatePosition({
      revealed: position.revealed || selectionReady,
      top: nextTop,
    })
  }, [
    getPosition,
    loading,
    resetVersion,
    selectedIndex,
    selectionReady,
    updatePosition,
    visible,
  ])

  const handleScroll = useCallback(() => {
    const list = listRef.current
    if (!list || !visible || loading || restored.current !== list) return
    const nextTop = list.scrollTop
    if (nextTop !== getPosition().top) {
      updatePosition({ interacted: true, top: nextTop })
    }
    const nextRange = computeVirtualRange(
      offsetsRef.current,
      nextTop,
      list.clientHeight || viewportRef.current,
    )
    if (
      nextRange.start !== rangeRef.current.start
      || nextRange.end !== rangeRef.current.end
    ) {
      setScrollTop(nextTop)
    }
  }, [getPosition, loading, updatePosition, visible])

  const search = useCallback(
    (query: string) => {
      state.setQuery(query)
      updatePosition({ interacted: true, top: 0 })
      setScrollTop(0)
      setSettled(true)
      if (listRef.current) listRef.current.scrollTop = 0
    },
    [state, updatePosition],
  )

  const sections = useMemo(() => sliceVisibleSections(rows, range), [rows, range])
  const totalHeight = offsets.at(-1) ?? 0
  const topSpacer = range.end >= range.start ? (offsets[range.start] ?? 0) : 0
  const bottomSpacer = range.end >= range.start
    ? Math.max(0, totalHeight - (offsets[range.end + 1] ?? totalHeight))
    : 0

  return {
    listRef,
    measureRef,
    sections,
    topSpacer,
    bottomSpacer,
    search,
    handleScroll,
  }
}

function offsetTopWithin(element: HTMLElement, ancestor: HTMLElement) {
  let top = 0
  let current: HTMLElement | null = element
  while (current && current !== ancestor) {
    top += current.offsetTop
    current = current.offsetParent as HTMLElement | null
  }
  return top
}

function revealSelection(
  list: HTMLElement,
  offsets: readonly number[],
  selectedIndex: number,
  viewportHeight: number,
) {
  const selected = list.querySelector<HTMLElement>(
    '[data-picker-choice][aria-current="true"]',
  )
  if (selected) {
    const top = offsetTopWithin(selected, list)
    const bottom = top + selected.offsetHeight
    if (top < list.scrollTop) list.scrollTop = top
    else if (bottom > list.scrollTop + list.clientHeight) {
      list.scrollTop = bottom - list.clientHeight
    }
    return
  }
  if (selectedIndex >= 0) {
    list.scrollTop = revealScrollTop(
      offsets,
      selectedIndex,
      list.scrollTop,
      viewportHeight || list.clientHeight,
    )
  }
}
