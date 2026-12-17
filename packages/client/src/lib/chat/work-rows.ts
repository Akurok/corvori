import type { DetailWindow } from './row-expansion-state'
import type { MessageRow } from './rows'
import { ESTIMATED_WORK_ROW_HEIGHT, type ReasoningAddress } from './work-layout'
import { type ShellRowSource, waitingShellsByRow } from './work-shells'
import type { WorkTransition } from './work-state'

type ProjectionOptions = ShellRowSource & {
  open: ReadonlySet<string>
  transitions?: ReadonlyMap<string, WorkTransition>
}

type WorkRow = Extract<MessageRow, { kind: 'group' }>
type WorkRun = { workId: string; start: number; rows: WorkRow[] }
type WorkRowPosition = { run: WorkRun; index: number }
type WaitingShells = ReturnType<typeof waitingShellsByRow>

/** Folds work children and lets the sender header represent a lone thought. */
export function projectWorkRows(
  rows: MessageRow[],
  options: ProjectionOptions,
  waiting = waitingShellsByRow(rows, options),
): MessageRow[] {
  return indexWorkRows(rows).project(options.open, options.transitions, waiting)
}

/** Indexes original detail runs between retained transcript rows. */
export function indexWorkRows(rows: MessageRow[]) {
  const headerThinking = new Set(
    rows.flatMap((row) =>
      row.kind === 'header' && row.reasoning
        ? row.reasoning.map(reasoningKey)
        : []
    ),
  )
  const entries: (MessageRow | WorkRun)[] = []
  const heightsByWork = new Map<string, number[]>()
  const positions = new Map<string, WorkRowPosition>()
  let run: WorkRun | undefined
  let carryGrouped = false

  for (const entry of rows) {
    if (isHeaderOnlyThought(entry, headerThinking)) {
      carryGrouped ||= Boolean(entry.grouped)
      continue
    }

    const canInheritGrouped = carryGrouped
      && entry.kind !== 'header'
      && entry.kind !== 'context-reset'
      && entry.kind !== 'presence'
    const row = canInheritGrouped ? { ...entry, grouped: true } : entry
    carryGrouped = false
    if (row.kind !== 'group' || !row.workId) {
      entries.push(row)
      run = undefined
      continue
    }

    const heights = heightsByWork.get(row.workId) ?? []
    const ordinal = heights.length
    heights.push(row.estimatedWorkDetailHeight ?? ESTIMATED_WORK_ROW_HEIGHT)
    heightsByWork.set(row.workId, heights)
    if (run?.workId !== row.workId) {
      run = { workId: row.workId, start: ordinal, rows: [] }
      entries.push(run)
    }
    positions.set(row.key, { run, index: run.rows.length })
    run.rows.push(row)
  }

  function project(
    open: ReadonlySet<string>,
    transitions: ReadonlyMap<string, WorkTransition> | undefined,
    waiting: WaitingShells,
  ) {
    const retained = retainedWorkRows(positions, transitions, waiting)
    const ranges = new Map<string, [number, number]>()
    for (const [id, transition] of transitions ?? []) {
      const heights = heightsByWork.get(id)
      if (heights && transition.detailWindow) {
        ranges.set(id, openingRange(heights, transition.detailWindow))
      }
    }
    const projected: MessageRow[] = []
    for (const entry of entries) {
      if ('kind' in entry) {
        projected.push(entry)
        continue
      }
      const { workId } = entry
      const range = ranges.get(workId)
      const first = range?.[0] ?? 0
      const end = open.has(workId)
        ? range?.[1] ?? heightsByWork.get(workId)!.length
        : 0
      appendWorkRun(projected, entry, first, end, retained.get(entry) ?? [])
    }
    return projected
  }

  return { has: (id: string) => heightsByWork.has(id), project }
}

/** Includes every estimated row intersecting the reveal's viewport budget. */
function openingRange(
  heights: number[],
  window: DetailWindow,
): [number, number] {
  const fromEnd = window.edge === 'end'
  let count = 0
  let remaining = window.pixels
  while (count < heights.length && remaining > 0) {
    const index = fromEnd ? heights.length - 1 - count : count
    remaining -= heights[index]!
    count++
  }
  return fromEnd ? [heights.length - count, heights.length] : [0, count]
}

function appendWorkRun(
  projected: MessageRow[],
  run: WorkRun,
  first: number,
  end: number,
  retained: [number, WorkRow][],
) {
  const start = Math.max(0, first - run.start)
  const stop = Math.min(run.rows.length, end - run.start)
  for (const [index, row] of retained) {
    if (index < start) projected.push(row)
  }
  for (let index = start; index < stop; index++) {
    projected.push(run.rows[index]!)
  }
  for (const [index, row] of retained) {
    if (index >= Math.max(start, stop)) projected.push(row)
  }
}

function retainedWorkRows(
  positions: ReadonlyMap<string, WorkRowPosition>,
  transitions: ReadonlyMap<string, WorkTransition> | undefined,
  waiting: WaitingShells,
) {
  const retained = new Map<WorkRun, Map<number, WorkRow>>()
  const keep = (key: string, promotedToolCallIds?: string[]) => {
    const position = positions.get(key)
    if (!position) return
    const { run, index } = position
    const rows = retained.get(run) ?? new Map<number, WorkRow>()
    const row = run.rows[index]!
    rows.set(index, promotedToolCallIds ? { ...row, promotedToolCallIds } : row)
    retained.set(run, rows)
  }
  for (const [workId, transition] of transitions ?? []) {
    if (transition.phase === 'closing' || transition.detailWindow) {
      for (const key of transition.mountedRows) {
        if (positions.get(key)?.run.workId === workId) keep(key)
      }
    }
  }
  for (const [key, shells] of waiting) {
    keep(key, shells.map((shell) => shell.toolCallId))
  }
  return new Map(
    [...retained].map(([run, rows]) =>
      [run, [...rows].sort(([left], [right]) => left - right)] as const
    ),
  )
}

function reasoningKey(address: ReasoningAddress): string {
  return `${address.messageId}:${address.segmentIndex}:${address.groupIndex}`
}

function isHeaderOnlyThought(
  row: MessageRow,
  headerThinking: ReadonlySet<string>,
): boolean {
  return (
    row.kind === 'group'
    && !row.workId
    && headerThinking.has(reasoningKey(row))
  )
}
