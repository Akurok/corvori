import type { WindowVirtualizerHandle } from 'virtua'
import {
  ACTION_ITEMS_LENGTH_CHANGE,
  createListLayout,
  createVirtualStore,
  createWindowDriver,
  createContainerDriver,
} from 'virtua/unstable_core'

import type { RowTransition } from './row-expansion-state'
import type { MessageRow } from './rows'

type ItemRange = [start: number, end: number]
type ItemResize = readonly [index: number, size: number]

type StoreUpdate = (
  action: number,
  payload?: number | readonly ItemResize[],
  option?: number | boolean,
) => void

// Virtua's core entry point does not publish the internal layout types.
type ListLayout = {
  $getRange: (start: number, end: number) => ItemRange
  $findIndex: (offset: number) => number
  $getItemOffset: (index: number) => number
  $getItemSize: (index: number) => number
  $isSizeEqual: (index: number, size?: number) => boolean
  $setItemSizes: (sizes: readonly ItemResize[], viewportSize: number) => void
  $getTotalSize: () => number
  $getLength: () => number
  $setLength: (length: number, shift?: boolean) => void
  $isEstimating: () => boolean
  $snapshot: () => WindowVirtualizerHandle['cache']
}

type WindowStore = {
  $getStateVersion: () => number
  $getRange: (buffer: number) => ItemRange
  $getItemOffset: (index: number) => number
  $getScrollOffset: () => number
  $isScrolling: () => boolean
  $getViewportSize: () => number
  $getStartSpacerSize: () => number
  $getTotalSize: () => number
  $update: StoreUpdate
  $subscribe: (event: number, callback: (sync?: boolean) => void) => () => void
  $dispose: () => void
}

type WindowDriver = {
  $observe: (container: HTMLElement, viewport?: HTMLElement) => void
  $observeItem: (element: HTMLElement, index: number) => () => void
  $scroll: WindowVirtualizerHandle['scrollToIndex']
  $effect: () => void
  $dispose: () => void
}

type LayoutRow = {
  key: string
  detail?: { index: number; phase?: RowTransition['phase']; staged?: boolean }
}

// Virtua's snapshot uses -1 for items that fall back to the size estimate.
const UNMEASURED = -1
export const TRANSCRIPT_OVERSCAN = 200
const MIN_DETAIL_HEIGHT = 16

function transcriptDetailLimit(viewportSize: number) {
  const budget = viewportSize + 2 * TRANSCRIPT_OVERSCAN
  return Math.ceil(budget / MIN_DETAIL_HEIGHT)
}

/** Describes work and note detail rows that can be inserted inside the list. */
export function describeTranscriptRows(
  rows: readonly MessageRow[],
  transitions: ReadonlyMap<string, RowTransition>,
): LayoutRow[] {
  const groupCounts = new Map<string, number>()
  return rows.map((row) => {
    const id = detailGroupId(row)
    if (!id) return { key: row.key }

    const index = groupCounts.get(id) ?? 0
    groupCounts.set(id, index + 1)
    return {
      key: row.key,
      detail: {
        index,
        phase: transitions.get(id)?.phase,
        staged: !!transitions.get(id)?.detailWindow,
      },
    }
  })
}

function detailGroupId(row: MessageRow) {
  if (row.kind === 'hidden') return row.noteGroupId
  if (row.kind === 'group' && !row.promotedToolCallIds) return row.workId
}

/**
 * Keep the same keyed measurements for page and panel transcripts.
 */
export function createTranscriptVirtualizer(
  initialRows: readonly LayoutRow[],
  nested = false,
) {
  const layout = createTranscriptLayout(initialRows)
  const store: WindowStore = createVirtualStore(layout)
  let editingIndex = -1
  const createDriver = nested ? createContainerDriver : createWindowDriver
  const driver: WindowDriver = createDriver(
    createEditingStore(store, () => editingIndex),
    layout,
    false,
  )

  function update(rows: readonly LayoutRow[], shift: boolean, editing = -1) {
    editingIndex = editing
    if (layout.reconcile(rows, shift)) return
    store.$update(ACTION_ITEMS_LENGTH_CHANGE, rows.length, shift)
  }

  function viewportRange(
    viewportStart: number,
    viewportSize: number,
  ): ItemRange {
    if (!layout.$getLength()) return [0, -1]

    const start = viewportStart - store.$getItemOffset(0) - TRANSCRIPT_OVERSCAN
    const end = start + viewportSize + 2 * TRANSCRIPT_OVERSCAN
    if (end <= 0 || start >= layout.$getTotalSize()) return [0, -1]
    return layout.$getRange(Math.max(0, start), end)
  }

  function visibleIndices(
    rows: readonly LayoutRow[],
    viewportStart?: number,
    viewportSizeOverride?: number,
  ) {
    const viewportSize = viewportSizeOverride ?? store.$getViewportSize()
    const [start, end] = viewportStart === undefined
      ? store.$getRange(TRANSCRIPT_OVERSCAN)
      : viewportRange(viewportStart, viewportSize)
    const detailLimit = transcriptDetailLimit(viewportSize)
    const indices: number[] = []
    for (let index = start; index <= end; index++) {
      const detail = rows[index]!.detail
      // Collapsed details share an offset. Only mount the portion that can
      // animate into the viewport and overscan before the group finishes opening.
      const defer = detail && !detail.staged && isOpening(detail.phase)
      if (defer && detail.index >= detailLimit) {
        continue
      }
      indices.push(index)
    }
    return indices
  }

  return { layout, store, driver, update, visibleIndices }
}

/** Measures the edited row without anchoring the next row to its old offset. */
function createEditingStore(store: WindowStore, editingIndex: () => number) {
  const update: StoreUpdate = (action, payload, option) => {
    const index = editingIndex()
    // Row resize is Virtua's only array-valued store action.
    if (!Array.isArray(payload) || option || index < 0) {
      store.$update(action, payload, option)
      return
    }

    const resizes: readonly ItemResize[] = payload
    const edited = resizes.find(([row]) => row === index)
    if (!edited) {
      store.$update(action, resizes)
      return
    }

    store.$update(action, resizes.filter(([row]) => row !== index))
    // Virtua's reindex path records measurements without a scroll jump.
    store.$update(action, [edited], true)
  }
  return {
    ...store,
    $update: update,
  }
}

function createTranscriptLayout(initialRows: readonly LayoutRow[]) {
  let rows = initialRows
  let layout: ListLayout = createListLayout(initialRows.length)

  function reconcile(next: readonly LayoutRow[], shift: boolean) {
    if (rows === next) return false
    const previous = rows
    rows = next
    if (shift || !needsReconciliation(previous, next)) return false

    const [sizes, estimate] = layout.$snapshot()
    const oldIndices = new Map(previous.map((row, index) => [row.key, index]))
    const nextSizes = next.map((row) => {
      const index = oldIndices.get(row.key)
      if (index === undefined) {
        return row.detail?.phase === 'preparing' ? 0 : UNMEASURED
      }

      const size = sizes[index]!
      // Give deferred details ordinary estimates as soon as they can mount.
      const finishedOpening = openingFinished(previous[index]!, row)
      return size === 0 && finishedOpening ? UNMEASURED : size
    })
    layout = rebuildLayout(nextSizes, estimate, layout.$isEstimating())
    return true
  }

  // The driver and store retain references to these methods across row updates.
  const liveLayout: ListLayout = {
    $getRange: (...args) => layout.$getRange(...args),
    $findIndex: (...args) => layout.$findIndex(...args),
    $getItemOffset: (...args) => layout.$getItemOffset(...args),
    $getItemSize: (...args) => layout.$getItemSize(...args),
    $isSizeEqual: (...args) => layout.$isSizeEqual(...args),
    $setItemSizes: (...args) => layout.$setItemSizes(...args),
    $getTotalSize: () => layout.$getTotalSize(),
    $getLength: () => layout.$getLength(),
    $setLength: (...args) => layout.$setLength(...args),
    $isEstimating: () => layout.$isEstimating(),
    $snapshot: () => layout.$snapshot(),
  }
  return { ...liveLayout, reconcile }
}

function rebuildLayout(
  sizes: number[],
  estimate: number | undefined,
  estimating: boolean,
): ListLayout {
  if (!estimating) {
    return createListLayout(sizes.length, estimate, [sizes, estimate])
  }

  // Retain the accumulated measurements while Virtua is still estimating.
  const layout: ListLayout = createListLayout(sizes.length, undefined, [
    [],
    estimate,
  ])
  const measured: ItemResize[] = []
  sizes.forEach((size, index) => {
    if (size !== UNMEASURED) measured.push([index, size])
  })
  layout.$setItemSizes(measured, 0)
  return layout
}

function isOpening(phase?: RowTransition['phase']) {
  return phase === 'preparing' || phase === 'opening'
}

function openingFinished(previous: LayoutRow, next: LayoutRow) {
  return isOpening(previous.detail?.phase) && !next.detail?.phase
}

function needsReconciliation(
  previous: readonly LayoutRow[],
  next: readonly LayoutRow[],
) {
  const [shorter, longer] = previous.length <= next.length
    ? [previous, next]
    : [next, previous]
  const sharedPrefix = shorter.every(
    (row, index) => row.key === longer[index]!.key,
  )
  // Reuse measurements by key when a row moves to a different index.
  if (!sharedPrefix) return true

  if (previous.length === next.length) {
    return previous.some((row, index) => openingFinished(row, next[index]!))
  }

  const isTransitioning = (row: LayoutRow) => !!row.detail?.phase
  return previous.some(isTransitioning) || next.some(isTransitioning)
}
