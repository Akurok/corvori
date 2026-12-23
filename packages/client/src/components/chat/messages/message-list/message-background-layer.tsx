import { useMessageAppearance } from '@/hooks/chat/appearances'
import { useMessageStore } from '@/hooks/chat/messages'
import { type MessageBackgroundRange, messageBackgroundRanges } from '@/lib/chat/message-backgrounds'
import { isNoteBoundaryRow } from '@/lib/chat/note-rows'
import type { MessageRow } from '@/lib/chat/rows'
import { useScopedAppearance } from '@/lib/chat/scoped-appearance'
import { Fragment, memo, type RefObject, useMemo, useRef, useSyncExternalStore } from 'react'

import { type HighlightSelection, type HighlightTarget, MESSAGE_HIGHLIGHT_PADDING, MessageHighlightLayer, useMessageHighlight, useMessageHighlightRef } from '../message-highlight-context'
import { getRowSpacing } from './row-spacing'

type MessageBackgroundLayerProps = {
  root: RefObject<HTMLElement | null>
  layoutVersion: number
  showBackgrounds: boolean
  rows: readonly MessageRow[]
  visibleIndices: readonly number[]
  getOffset: (index: number) => number
  getSize: (index: number) => number
}

type SelectionRange = Pick<MessageBackgroundRange, 'first' | 'last'> & {
  flatStart?: boolean
  flatEnd?: boolean
}

export function MessageBackgroundLayer({
  root,
  layoutVersion,
  showBackgrounds,
  rows,
  visibleIndices,
  getOffset,
  getSize,
}: MessageBackgroundLayerProps) {
  const target = useMessageHighlight()?.target
  const selection = target && 'messageIds' in target
    ? target.messageIds
    : undefined
  const selectionRanges = useRef<HTMLDivElement>(null)
  const ranges = useMemo(
    () => (showBackgrounds ? messageBackgroundRanges(rows) : []),
    [rows, showBackgrounds],
  )
  const { ranges: selectedRanges, detachedHeader } = useMemo(
    () => messageSelectionSurfaces(rows, ranges, selection, showBackgrounds),
    [rows, ranges, selection, showBackgrounds],
  )
  const rowRanges = useMemo(
    () => selectionRowRanges(rows, target, ranges),
    [rows, target, ranges],
  )
  const firstVisible = visibleIndices[0]
  const lastVisible = visibleIndices.at(-1)
  const showSurfaces = (showBackgrounds || selection || rowRanges.length > 0)
    && firstVisible !== undefined
    && lastVisible !== undefined
  const isVisible = ({ first, last }: { first: number; last: number }) =>
    showSurfaces && last >= firstVisible && first <= lastVisible

  return (
    <>
      {showSurfaces && (
        <div aria-hidden className='pointer-events-none absolute inset-0 z-0'>
          {ranges.filter(isVisible).map(renderRange)}
          <div ref={selectionRanges} className='invisible contents'>
            {selectedRanges.filter(isVisible).map(renderSelection)}
            {rowRanges.filter(isVisible).map(renderSelection)}
          </div>
        </div>
      )}
      <MessageHighlightLayer
        root={root}
        rows={rows}
        layoutVersion={layoutVersion}
        selectionRanges={selectionRanges}
        detachedHeader={detachedHeader}
      />
    </>
  )

  function renderSelection({
    first,
    last,
    flatStart = false,
    flatEnd = false,
  }: SelectionRange) {
    const padding = showBackgrounds ? 0 : MESSAGE_HIGHLIGHT_PADDING
    const insetInline = showBackgrounds
      ? 'calc(-1 * var(--message-surface-outset))'
      : `-${padding}px`
    const insetInlineStart = !showBackgrounds && rows[first]?.kind === 'header'
      ? `calc(-1 * var(--message-gutter) - ${padding}px)`
      : undefined
    return (
      <div
        key={`selection:${rows[first]!.key}`}
        data-flat-start={flatStart || undefined}
        data-flat-end={flatEnd || undefined}
        className='chat-message-highlight absolute'
        style={{
          ...spanStyle(first, last, flatStart, flatEnd, padding),
          insetInline,
          ...(insetInlineStart && { insetInlineStart }),
        }}
      />
    )
  }

  function renderRange({
    first,
    last,
    paletteMessageId,
    messages,
  }: MessageBackgroundRange) {
    if (getOffset(last) + getSize(last) <= getOffset(first)) return null

    const singleMessage = messages.length === 1
    return (
      <Fragment key={rows[first]!.key}>
        <BackgroundSurface
          paletteMessageId={paletteMessageId}
          messageId={singleMessage ? messages[0]!.messageId : undefined}
          style={spanStyle(first, last, false, false)}
        >
          <SenderTint messageId={paletteMessageId} />
        </BackgroundSurface>
        {!singleMessage
          && messages.filter(isVisible).map((span) => {
            // Each note chip registers its own highlight, including in an open stack.
            if (isNoteBoundaryRow(rows[span.first])) return null
            const flatStart = span.first !== first
            const flatEnd = span.last !== last
            return (
              <BackgroundSurface
                key={span.messageId}
                messageId={span.messageId}
                flatStart={flatStart}
                flatEnd={flatEnd}
                style={spanStyle(span.first, span.last, flatStart, flatEnd)}
              />
            )
          })}
      </Fragment>
    )
  }

  function spanStyle(
    first: number,
    last: number,
    flatStart: boolean,
    flatEnd: boolean,
    padding = 0,
  ) {
    // Divide the shared background at the same midpoint as the gap menu.
    const start = rowEdge(first, flatStart ? 2 : 1)
    const end = flatEnd
      ? rowEdge(last + 1, 2)
      : `${getOffset(last) + getSize(last)}px`
    const top = padding ? `calc(${start} - ${padding}px)` : start
    const bottom = padding
      ? `calc(100% - ${end} - ${padding}px)`
      : `calc(100% - ${end})`
    return { top, bottom }
  }

  function rowEdge(index: number, divisor: number) {
    const offset = `${getOffset(index)}px`
    const gap = getRowSpacing(rows[index], rows[index - 1])
    return gap ? `calc(${offset} + ${gap} / ${divisor})` : offset
  }
}

function selectionRowRanges(
  rows: readonly MessageRow[],
  target: HighlightSelection | null | undefined,
  backgrounds: readonly MessageBackgroundRange[],
): SelectionRange[] {
  if (
    !target
    || 'range' in target
    || 'messageIds' in target
    || 'attachment' in target
    || 'link' in target
  ) {
    return []
  }
  if ('workId' in target) {
    const range = workSelectionRange(rows, target.workId, backgrounds)
    return range ? [range] : []
  }
  if ('targets' in target) {
    return blockSelectionRanges(rows, target.targets, backgrounds)
  }
  if (target.groupIndex === null) {
    const range = noteSelectionRange(rows, backgrounds, target.messageId)
    return range ? [range] : []
  }
  return blockSelectionRanges(rows, [target], backgrounds)
}

/** Maps block targets inside message backgrounds to edge-aligned row slices. */
function blockSelectionRanges(
  rows: readonly MessageRow[],
  targets: readonly HighlightTarget[],
  backgrounds: readonly MessageBackgroundRange[],
): SelectionRange[] {
  if (!backgrounds.length) return []
  const ranges: SelectionRange[] = []
  for (const target of targets) {
    if (
      target.groupIndex === null
      || target.surface === 'header'
      || target.surface === 'thought'
      || target.fit === 'surface'
    ) {
      return []
    }
    const segmentIndex = target.segmentIndex ?? 0
    const index = rows.findIndex(
      (row) =>
        (row.kind === 'group' || row.kind === 'plan')
        && row.messageId === target.messageId
        && row.segmentIndex === segmentIndex
        && row.groupIndex === target.groupIndex,
    )
    const range = index >= 0
      ? alignToBackground({ first: index, last: index }, backgrounds)
      : undefined
    if (!range) return []
    ranges.push(range)
  }
  return ranges
}

function workSelectionRange(
  rows: readonly MessageRow[],
  workId: string,
  backgrounds: readonly MessageBackgroundRange[],
): SelectionRange | undefined {
  const first = rows.findIndex(
    (row) => row.kind === 'work' && row.work.id === workId,
  )
  if (first < 0) return
  let last = first
  for (let index = first + 1; index < rows.length; index++) {
    const row = rows[index]!
    // Empty footer anchors can sit between details from consecutive messages.
    if (row.kind === 'footer') continue
    if (row.kind !== 'group' || row.workId !== workId) break
    last = index
  }
  const range = { first, last }
  return alignToBackground(range, backgrounds) ?? range
}

/** Use the background slice for one note without including its group header. */
function noteSelectionRange(
  rows: readonly MessageRow[],
  backgrounds: readonly MessageBackgroundRange[],
  messageId?: string,
): SelectionRange | undefined {
  if (!messageId || !backgrounds.length) return
  const index = rows.findIndex(
    (row) => row.kind === 'hidden' && row.messageId === messageId,
  )
  if (index < 0) return
  return alignToBackground({ first: index, last: index }, backgrounds)
}

/** Round the selected slice only where it reaches the edge of its background. */
function alignToBackground(
  { first, last }: SelectionRange,
  backgrounds: readonly MessageBackgroundRange[],
): SelectionRange | undefined {
  const background = backgrounds.find(
    (span) => span.first <= first && last <= span.last,
  )
  if (!background) return
  return {
    first,
    last,
    flatStart: first > background.first,
    flatEnd: last < background.last,
  }
}

/** A thought shown separately from its message uses the header's own bounds. */
function messageSelectionSurfaces(
  rows: readonly MessageRow[],
  backgrounds: readonly MessageBackgroundRange[],
  selection?: ReadonlySet<string>,
  showBackgrounds = false,
) {
  const ranges = selection
    ? messageBackgroundRanges(rows, selection, {
      includeHeaders: !showBackgrounds,
    }).map((range) => alignToBackground(range, backgrounds) ?? range)
    : []
  if (selection?.size !== 1) return { ranges }

  if (showBackgrounds) {
    const header = rows.find(
      (row): row is Extract<MessageRow, { kind: 'header' }> =>
        row.kind === 'header'
        && Boolean(row.reasoning?.some((item) => selection.has(item.messageId))),
    )
    const primary = header?.reasoning?.at(-1)
    if (!primary) return { ranges }
    return {
      ranges,
      detachedHeader: { ...primary, surface: 'header' as const },
    }
  }

  const isolated = ranges.find(
    ({ first, last }) => first === last && rows[first]?.kind === 'header',
  )
  const header = isolated && rows[isolated.first]
  const primary = header?.kind === 'header' ? header.reasoning?.at(-1) : undefined
  if (!primary) return { ranges }

  return {
    ranges: ranges.filter((range) => range !== isolated),
    detachedHeader: { ...primary, surface: 'header' as const },
  }
}

type BackgroundSurfaceProps = {
  paletteMessageId?: string
  messageId?: string
  style: React.CSSProperties
  flatStart?: boolean
  flatEnd?: boolean
  children?: React.ReactNode
}

function BackgroundSurface({
  paletteMessageId,
  messageId,
  style,
  flatStart,
  flatEnd,
  children,
}: BackgroundSurfaceProps) {
  // A single-message surface can use the same element for tint and selection.
  const highlightRef = useMessageHighlightRef({
    messageId: messageId ?? '',
    segmentIndex: null,
    groupIndex: null,
    surface: 'background',
  })

  return (
    <div
      ref={messageId ? highlightRef : undefined}
      data-slot={paletteMessageId
        ? 'message-background'
        : 'message-background-part'}
      data-palette-message-id={paletteMessageId}
      data-flat-start={flatStart || undefined}
      data-flat-end={flatEnd || undefined}
      className='chat-message-background absolute'
      style={style}
    >
      {children}
    </div>
  )
}

const SenderTint = memo(function SenderTint({
  messageId,
}: {
  messageId: string
}) {
  const store = useMessageStore()
  const role = useSyncExternalStore(
    store.subscribe,
    () => store.getMessage(messageId)?.role,
  )
  const record = useSyncExternalStore(store.subscribe,
    () => store.getMessageMetadata(messageId))
  const { look } = useMessageAppearance(role ?? 'system', record)
  const palette = useScopedAppearance({ vars: look.vars, isDark: look.isDark })

  return <div data-slot='message-background-tint' className={palette} />
})
