import type { MessageRow } from './rows'
import type { ReasoningAddress } from './work-layout'
import { type ShellRowSource, waitingShellsByRow } from './work-shells'
import type { WorkTransition } from './work-state'

type ProjectionOptions = ShellRowSource & {
  open: ReadonlySet<string>
  transitions?: ReadonlyMap<string, WorkTransition>
}

/** Folds work children and lets the sender header represent a lone thought. */
export function projectWorkRows(
  rows: MessageRow[],
  options: ProjectionOptions,
  waiting = waitingShellsByRow(rows, options),
): MessageRow[] {
  const headerThinking = new Map(
    rows.flatMap((row) =>
      row.kind === 'header' && row.reasoning
        ? [[row.reasoning.messageId, row.reasoning] as const]
        : [],
    ),
  )
  return rows.flatMap<MessageRow>((entry, index) => {
    const reasoning = headerThinking.get(entry.messageId)
    if (isHeaderOnlyThought(entry, reasoning)) return []

    const previous = rows[index - 1]
    const continuesSenderGroup =
      previous?.grouped && isHeaderOnlyThought(previous, reasoning)
    const row = continuesSenderGroup ? { ...entry, grouped: true } : entry
    if (row.kind !== 'group' || !row.workId) return [row]

    const transition = options.transitions?.get(row.workId)
    if (options.open.has(row.workId)) return [row]
    const promotedToolCallIds = waiting
      .get(row.key)
      ?.map((shell) => shell.toolCallId)
    if (promotedToolCallIds?.length) return [{ ...row, promotedToolCallIds }]
    return transition?.phase === 'closing' &&
      transition.mountedRows.has(row.key)
      ? [row]
      : []
  })
}

function isHeaderOnlyThought(
  row: MessageRow,
  reasoning: ReasoningAddress | undefined,
): boolean {
  return (
    row.kind === 'group' &&
    !row.workId &&
    reasoning?.messageId === row.messageId &&
    reasoning.segmentIndex === row.segmentIndex &&
    reasoning.groupIndex === row.groupIndex
  )
}
