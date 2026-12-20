import { COLLAPSIBLE_TUCK_PX } from '@/lib/chat/collapsible-motion'
import type { RowTransition } from '@/lib/chat/row-expansion-state'

type TransitionRow = {
  item: HTMLElement
  content: HTMLElement
  group: string | undefined
  top: number
  bottom: number
  height: number
  trailingSpace: number
}

/** Keeps each mounted run at its open spacing behind one moving clip edge. */
export function positionTransitionContent(
  root: HTMLElement,
  transitions: ReadonlyMap<string, RowTransition>,
) {
  const panels = root.querySelectorAll<HTMLElement>(
    ':scope > [data-slot="virtualized-item"] > [data-slot="virtualized-row-transition"][data-state]',
  )
  const runs: TransitionRow[][] = []
  let run: TransitionRow[] = []
  for (const panel of panels) {
    const row = measureTransitionRow(panel)
    const previous = run.at(-1)
    if (!previous || !sharesClip(previous, row)) {
      run = []
      runs.push(run)
    }
    run.push(row)
  }

  // Read every row before applying translations to the visible layers.
  for (const rows of runs) {
    const group = rows[0]!.group
    const transition = group ? transitions.get(group) : undefined
    positionRun(rows, transition?.detailWindow?.edge)
  }
}

function sharesClip(previous: TransitionRow, row: TransitionRow) {
  if (previous.group !== row.group) return false
  if (previous.item.nextElementSibling === row.item) return true
  // Consecutive work details can have an empty message footer between them.
  return Math.abs(previous.bottom + previous.trailingSpace - row.top) <= 1
}

function measureTransitionRow(panel: HTMLElement): TransitionRow {
  const item = panel.parentElement!
  const content = panel.querySelector<HTMLElement>(
    '[data-slot="virtualized-row-content"]',
  )!
  const { top, bottom } = panel.getBoundingClientRect()
  return {
    item,
    content,
    group: item.dataset.noteGroupId ?? item.dataset.workId,
    top,
    bottom,
    height: content.getBoundingClientRect().height,
    trailingSpace: item.getBoundingClientRect().bottom - bottom,
  }
}

function positionRun(rows: TransitionRow[], edge?: 'start' | 'end') {
  const { top: start, clipStart, clipEnd } = revealBounds(rows, edge)
  let top = start + tuckOffset(rows, edge)
  for (const row of rows) {
    const clipTop = clipStart - top
    const clipBottom = top + row.height - clipEnd
    row.content.style.setProperty(
      '--transition-content-offset',
      `${top - row.top}px`,
    )
    row.content.style.setProperty(
      '--transition-content-clip',
      `inset(${clipTop}px -100vw ${clipBottom}px -100vw)`,
    )
    top += row.height + row.trailingSpace
  }
}

/** Glides the whole run subtly toward its anchor edge in lockstep with row height. */
function tuckOffset(rows: TransitionRow[], edge?: 'start' | 'end') {
  const contentHeight = rows.reduce((sum, row) => sum + row.height, 0)
  if (contentHeight <= 0) return 0 // dprint-ignore
  const panelHeight = rows.reduce((sum, row) => sum + Math.max(0, row.bottom - row.top), 0)
  const progress = Math.max(0, Math.min(1, panelHeight / contentHeight))
  const direction = edge === 'end' ? 1 : -1
  return direction * Math.min(COLLAPSIBLE_TUCK_PX, contentHeight) * (1 - progress)
}

function revealBounds(rows: TransitionRow[], edge?: 'start' | 'end') {
  const first = rows[0]!
  const last = rows.at(-1)!
  const start = first.top
  const end = last.bottom
  if (!edge) return { top: start, clipStart: start, clipEnd: end }

  const fullHeight = rows.reduce(
    (height, row) => height + row.height + row.trailingSpace,
    -last.trailingSpace,
  )
  const reserved = rows.reduce(
    (height, row) => height + row.bottom - row.top + row.trailingSpace,
    -last.trailingSpace,
  )
  const available = Math.max(0, end - start)
  const progress = fullHeight
    ? Math.max(0, Math.min(1, reserved / fullHeight))
    : 0
  // Keep the reveal visible even when one detail reserves many viewports.
  const reveal = fullHeight > innerHeight
    ? Math.min(available, progress * innerHeight)
    : available

  return edge === 'end'
    ? { top: end - fullHeight, clipStart: end - reveal, clipEnd: end }
    : { top: start, clipStart: start, clipEnd: start + reveal }
}
