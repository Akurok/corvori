import type { ScrollDeps } from '@/components/chat/messages/message-list/deps'
import type { useMessageStore } from '@/hooks/chat'
import { getNavPaddingPx } from '@/hooks/nav-padding'
import { workForMessage } from '@/lib/chat/adjacent-work'
import type { MessageWindowMetadata, WindowAnchor } from '@/lib/chat/message-store'
import { noteContentKey, noteExpansion, revealNote } from '@/lib/chat/note-state'
import type { PartAddress } from '@/lib/chat/parts'
import { findPartRow, findToolRow, type MessageRow } from '@/lib/chat/rows'
import { findScrollContentRow, type ScrollRowAddress } from '@/lib/chat/scroll-address'
import { openToolBlock } from '@/lib/chat/tool-expansion'
import { scrollAnchorElement } from '@/lib/chat/window-scroll-anchor'
import { workExpansion } from '@/lib/chat/work-state'
import type { ScrollOperation } from '@/lib/scroll-coordinator'
import { trackUntilSettled } from '@/lib/scroll-settle'
import { WindowScrollTarget } from '@/lib/scroll-target'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { WindowVirtualizerHandle } from 'virtua'

type SeekOptions = {
  anchorAround: (target: WindowAnchor) => void
  rows: MessageRow[]
  unavailableSeek?: MessageWindowMetadata['unavailableSeek']
  messageStore: ReturnType<typeof useMessageStore>
}

export type SeekTargetOptions = {
  kind?: 'restore' | 'navigate'
  /** Resolve URL targets by ID even if the caller has no local metadata. */
  anchorById?: boolean
  signal?: AbortSignal
  onCancelled?: () => void
  /** Offset (px) of the anchor row's top from the nav-padding line. */
  offset?: number
  /** Stable key of the exact row to align to, for sub-message precision. */
  rowKey?: string
  rowAddress?: ScrollRowAddress
  contentOffset?: boolean
  /**
   * Aligns to the exact message block rendering this tool call. Resolved once
   * the window has the message.
   */
  toolCallId?: string
  /** Aligns to the row rendering this exact part, including inside collapsed work. */
  part?: PartAddress
  /** Reports the row the seek settled on, or null when only the message was found. */
  onLocated?: (row: MessageRow | null) => void
  /** Called once the target has been reached and its position has settled. */
  onSettled?: () => void
  /** Called when the message can't be located even after anchoring the window. */
  onNotFound?: (missing?: 'message' | 'segment') => void
}

/** Row index and element to measure for alignment. */
type AlignTarget = { index: number; selector: string }

function isReasoningHeaderForMessage(row: MessageRow, id: string): boolean {
  return (
    row.kind === 'header'
    && Boolean(row.reasoning?.some((reasoning) => reasoning.messageId === id))
  )
}

function isFooterNoteForMessage(row: MessageRow, id: string): boolean {
  return row.kind === 'footer' && Boolean(row.notes?.messageIds.includes(id))
}

function findVisibleMessageRowIndex(rows: MessageRow[], id: string): number {
  const index = rows.findIndex(
    (row) =>
      (row.messageId === id && row.kind !== 'note-group')
      || (row.kind === 'work' && Boolean(workForMessage(row, id))),
  )
  if (index >= 0 && rows[index].kind !== 'footer') return index

  const header = rows.findIndex((row) => isReasoningHeaderForMessage(row, id))
  if (header >= 0) return header

  const footerNote = rows.findIndex((row) => isFooterNoteForMessage(row, id))
  return footerNote >= 0 ? footerNote : index
}

/** Resolves the row to align to, preferring the exact saved row over the message. */
function resolveAlignTarget(
  rows: MessageRow[],
  id: string,
  rowKey: string | undefined,
  rowAddress: ScrollRowAddress | undefined,
): AlignTarget | null {
  const content = rowAddress
    ? findScrollContentRow(rows, id, rowAddress)
    : undefined
  if (content) {
    return {
      index: rows.indexOf(content),
      selector: `[data-row-key="${CSS.escape(content.key)}"]`,
    }
  }
  if (rowKey !== undefined) {
    const keyIndex = rows.findIndex((row) => row.key === rowKey)
    if (keyIndex >= 0) {
      return {
        index: keyIndex,
        selector: `[data-row-key="${CSS.escape(rowKey)}"]`,
      }
    }
  }
  const messageIndex = findVisibleMessageRowIndex(rows, id)
  if (messageIndex < 0) return null
  return {
    index: messageIndex,
    selector: `[data-row-key="${CSS.escape(rows[messageIndex].key)}"]`,
  }
}

function findAlignElement(
  target: AlignTarget,
  toolCallId: string | undefined,
): HTMLElement | null {
  const row = document.querySelector<HTMLElement>(target.selector)
  if (!toolCallId || !row) return row
  return (
    row.querySelector<HTMLElement>(
      `[data-tool-call-id="${CSS.escape(toolCallId)}"]`,
    ) ?? row
  )
}

const windowTarget = new WindowScrollTarget()

/** Scrolls toward a tool without exceeding the document's scroll range. */
function scrollTowardTool(delta: number) {
  const top = windowTarget.getScrollTop()
  const bottom = windowTarget.getScrollHeight() - windowTarget.getClientHeight()
  const destination = Math.max(0, Math.min(top + delta, bottom))
  const distance = destination - top
  if (Math.abs(distance) > 1) {
    windowTarget.scrollTo({ top: destination, behavior: 'instant' })
  }
  return distance
}

function approachToolRow(
  virtualizer: WindowVirtualizerHandle | null,
  index: number,
  topPadding: number,
) {
  const transcript = document.querySelector('[data-slot="transcript-window"]')
  if (!transcript || !virtualizer) return
  const top = transcript.getBoundingClientRect().top
    + virtualizer.getItemOffset(index) - topPadding
  // The seek loop will align the exact tool once it mounts.
  scrollTowardTool(top)
}

/** How long to wait for an anchored window to surface the target before giving up. */
const NOT_FOUND_TIMEOUT_MS = 4000

/** Scrolls to a specific message, anchoring the window around it if unloaded. */
export function useSeek(
  deps: ScrollDeps,
  { anchorAround, rows, unavailableSeek, messageStore }: SeekOptions,
) {
  const { scroller, virtuaRef, rowsRef, topPadding } = deps
  const { beginPositioning, coordinator } = scroller
  const operationRef = useRef<ScrollOperation | null>(null)
  const seekSettleRef = useRef<(() => void) | null>(null)
  const [seekTick, setSeekTick] = useState(0)

  const pendingTargetRef = useRef<
    | ({
      id: string
      creationTime?: number
      segmentIndex?: number
      offset: number
      anchored: boolean
    } & SeekTargetOptions)
    | null
  >(null)

  const notFoundTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null)

  const clearNotFoundTimer = useCallback(() => {
    if (notFoundTimerRef.current !== null) {
      clearTimeout(notFoundTimerRef.current)
      notFoundTimerRef.current = null
    }
  }, [])

  const abandonTarget = useCallback((
    missing?: 'message' | 'segment',
  ) => {
    clearNotFoundTimer()
    const target = pendingTargetRef.current
    pendingTargetRef.current = null
    operationRef.current?.finish()
    target?.onNotFound?.(missing)
  }, [clearNotFoundTimer])

  // Prepare a message scroll event
  const requestScrollToMessage = useCallback((
    id: string,
    creationTime?: number,
    segmentIndex?: number,
    options?: SeekTargetOptions,
  ) => {
    if (options?.signal?.aborted) return
    // The tool seek realigns after measurements and owns those scroll writes.
    const operation = beginPositioning(
      options?.kind ?? 'navigate',
      Boolean(options?.toolCallId),
    )
    if (!operation) {
      options?.onCancelled?.()
      return
    }
    operationRef.current = operation
    options?.signal?.addEventListener(
      'abort',
      () => {
        if (operation.isCurrent()) coordinator.cancel()
      },
      { once: true },
    )
    operation.onCancel(() => {
      clearNotFoundTimer()
      pendingTargetRef.current = null
      seekSettleRef.current?.()
      options?.onCancelled?.()
    })
    clearNotFoundTimer()
    pendingTargetRef.current = {
      ...options,
      id,
      creationTime,
      segmentIndex: segmentIndex ?? options?.part?.segmentIndex,
      offset: options?.offset ?? 0,
      anchored: false,
    }
    setSeekTick((tick) => tick + 1)
  }, [beginPositioning, clearNotFoundTimer, coordinator])

  const revealCollapsedNote = useCallback((id: string) => {
    const collapsed = messageStore
      .getRows()
      .some((row) => row.kind === 'hidden' && row.messageId === id)
    if (collapsed) requestScrollToMessage(id)
  }, [messageStore, requestScrollToMessage])

  // Scroll to a target until its top settles at the offset below the nav padding
  const scrollToTargetSettled = useCallback((
    target: {
      id: string
      offset: number
      rowKey?: string
      rowAddress?: ScrollRowAddress
      contentOffset?: boolean
      toolCallId?: string
      onSettled?: () => void
    },
  ) => {
    seekSettleRef.current?.()
    const topPaddingPx = getNavPaddingPx(topPadding)

    seekSettleRef.current = trackUntilSettled(
      () => {
        if (!operationRef.current?.isCurrent()) return 0
        const resolved = resolveAlignTarget(
          rowsRef.current,
          target.id,
          target.rowKey,
          target.rowAddress,
        )
        if (!resolved) return null

        const el = findAlignElement(resolved, target.toolCallId)
        // Bring it closer if it's not mounted yet
        if (!el) {
          const virtualizer = virtuaRef.current
          if (target.toolCallId) {
            approachToolRow(virtualizer, resolved.index, topPaddingPx)
          } else {
            virtualizer?.scrollToIndex(resolved.index, {
              align: 'start',
              offset: -topPaddingPx,
            })
          }
          return null
        }

        const node = target.contentOffset ? scrollAnchorElement(el) : el
        const delta = node.getBoundingClientRect().top - topPaddingPx
          - target.offset
        if (target.toolCallId) return scrollTowardTool(delta)
        if (Math.abs(delta) > 1) window.scrollBy({ top: delta })
        return delta
      },
      {
        pending: () => !!target.toolCallId && coordinator.layoutPending,
        onDone: () => {
          if (!operationRef.current?.isCurrent()) return
          operationRef.current.finish()
          target.onSettled?.()
        },
      },
    )
  }, [topPadding, rowsRef, virtuaRef, coordinator])

  useEffect(
    () => () => {
      seekSettleRef.current?.()
      operationRef.current?.finish()
    },
    [],
  )

  useEffect(() => clearNotFoundTimer, [clearNotFoundTimer])

  const resolveBlockRow = useCallback((
    messageId: string,
    options: SeekTargetOptions,
  ) => {
    if (!options.toolCallId && !options.part) return undefined
    const message = messageStore.getMessage(messageId)
    if (!message) return undefined
    const record = messageStore.getMessageMetadata(messageId)
    const storedRows = messageStore.getRows()
    if (options.toolCallId) {
      // The stored rows include tool rows hidden by a collapsed summary.
      return findToolRow(storedRows, message, record, options.toolCallId)
    }
    if (options.part) {
      return findPartRow(storedRows, message, record, options.part)
    }
  }, [messageStore])

  // Resolve a pending scroll target, anchoring the window around it if needed
  useEffect(() => {
    const target = pendingTargetRef.current
    if (!target || !operationRef.current?.isCurrent()) return

    const loaded = target.segmentIndex === undefined
      ? rows.some((row) => row.messageId === target.id)
        || messageStore.getRows().some((row) => row.messageId === target.id)
      : messageStore
        .getRows()
        .some(
          (row) =>
            row.messageId === target.id
            && (row.kind === 'hidden'
              || (row.kind === 'group'
                && row.segmentIndex === target.segmentIndex)),
        )

    if (loaded) {
      clearNotFoundTimer()
      const storedRows = messageStore.getRows()
      const savedRow = target.rowAddress
        ? findScrollContentRow(storedRows, target.id, target.rowAddress)
        : target.rowKey
        ? storedRows.find((row) => row.key === target.rowKey)
        : undefined
      const noteRow = messageStore
        .getRows()
        .find((row) => row.kind === 'hidden' && row.messageId === target.id)
      const restoringGroupHeader = target.kind === 'restore'
        && savedRow?.kind === 'note-group'

      if (noteRow?.kind === 'hidden' && !restoringGroupHeader) {
        if (revealNote(noteRow)) return
      }

      const footerNoteRow = storedRows.find((row) =>
        isFooterNoteForMessage(row, target.id)
      )
      if (footerNoteRow?.kind === 'footer' && footerNoteRow.notes) {
        noteExpansion.setOpen(footerNoteRow.notes.key, true)
        if (footerNoteRow.notes.messageIds.length > 1) {
          noteExpansion.setOpen(noteContentKey(target.id), true)
        }
      }

      // Now that the message is in the window, narrow the target to the block
      const blockRow = resolveBlockRow(target.id, target)
      const hasVisibleBody = rows.some(
        (row) =>
          (row.messageId === target.id && row.kind !== 'footer')
          || (row.kind === 'work' && Boolean(workForMessage(row, target.id)))
          || isReasoningHeaderForMessage(row, target.id)
          || isFooterNoteForMessage(row, target.id),
      )
      const hiddenMessageRow = hasVisibleBody
        ? undefined
        : storedRows.find(
          (row) => row.messageId === target.id && row.kind === 'group' && row.workId,
        )
      const hiddenRow = blockRow ?? savedRow ?? hiddenMessageRow
      const hiddenWorkId = hiddenRow?.kind === 'group'
        ? hiddenRow.workId
        : undefined
      const workCollapsed = hiddenWorkId
        && !workExpansion.getSnapshot().has(hiddenWorkId)
      const stagedWork = hiddenWorkId
        && workExpansion.getProjection().get(hiddenWorkId)?.detailWindow

      if (hiddenWorkId && (workCollapsed || stagedWork)) {
        workExpansion.setOpen(hiddenWorkId, true)
        return
      }

      if (target.toolCallId && blockRow?.kind === 'group') {
        openToolBlock(target.id, target.toolCallId)
      }
      pendingTargetRef.current = null
      target.onLocated?.(blockRow ?? noteRow ?? null)

      scrollToTargetSettled({
        ...target,
        rowKey: blockRow?.key ?? target.rowKey ?? noteRow?.key,
      })

      return
    }

    const failed = target.anchored
      && unavailableSeek?._id === target.id
      && unavailableSeek.segmentIndex === target.segmentIndex
    if (failed) {
      abandonTarget(unavailableSeek.missing)
      return
    }

    if (
      !target.anchored
      && (target.anchorById || target.creationTime !== undefined)
    ) {
      target.anchored = true
      // URL targets wait for the anchor response to distinguish missing data
      // from a slow request. Local scroll requests retain their timeout.
      if (!target.anchorById) {
        notFoundTimerRef.current = setTimeout(
          abandonTarget,
          NOT_FOUND_TIMEOUT_MS,
        )
      }
      anchorAround({
        _id: target.id,
        segmentIndex: target.segmentIndex,
      })
      return
    }

    if (!target.anchored) abandonTarget()
  }, [
    seekTick,
    rows,
    unavailableSeek,
    scrollToTargetSettled,
    resolveBlockRow,
    anchorAround,
    abandonTarget,
    clearNotFoundTimer,
    messageStore,
  ])

  return { revealCollapsedNote, requestScrollToMessage }
}
