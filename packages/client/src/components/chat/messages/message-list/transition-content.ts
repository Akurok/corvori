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
export function positionTransitionContent(root: HTMLElement) {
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
  for (const rows of runs) positionRun(rows)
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

function positionRun(rows: TransitionRow[]) {
  const start = rows[0]!.top
  const end = rows.at(-1)!.bottom
  let top = start
  for (const row of rows) {
    const clipTop = start - top
    const clipBottom = top + row.height - end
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
