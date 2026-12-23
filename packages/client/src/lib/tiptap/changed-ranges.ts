import type { PositionRange } from '@/lib/tiptap/lines'
import type { Transaction } from '@tiptap/pm/state'
import { AddMarkStep, AddNodeMarkStep, AttrStep, DocAttrStep, type Mapping, RemoveMarkStep, RemoveNodeMarkStep } from '@tiptap/pm/transform'

/** Clamps, pads, sorts, and merges overlapping document ranges. */
export function mergeRanges(
  ranges: readonly PositionRange[],
  docSize: number,
  pad = 0,
): PositionRange[] {
  if (!ranges.length) return []
  const clamped = ranges.map(({ from, to }) => ({
    from: Math.max(0, Math.min(docSize, from - pad)),
    to: Math.max(0, Math.min(docSize, to + pad)),
  }))
  clamped.sort((a, b) => a.from - b.from || a.to - b.to)
  const merged: PositionRange[] = [clamped[0]]
  for (let i = 1; i < clamped.length; i++) {
    const next = clamped[i]
    const prev = merged.at(-1)!
    if (next.from <= prev.to) prev.to = Math.max(prev.to, next.to)
    else merged.push(next)
  }
  return merged
}

/** Maps document ranges forward through a ProseMirror mapping. */
export function mapRanges(
  ranges: readonly PositionRange[],
  mapping: Mapping,
): PositionRange[] {
  if (!ranges.length || !mapping.maps.length) return [...ranges]
  return ranges.map(({ from, to }) => ({
    from: mapping.map(from, -1),
    to: mapping.map(to, 1),
  }))
}

/** Maps document ranges forward through a slice of transactions. */
export function mapTransactionsRanges(
  ranges: readonly PositionRange[],
  transactions: readonly Transaction[],
  fromIndex = 0,
): PositionRange[] {
  let current = [...ranges]
  for (let i = fromIndex; i < transactions.length; i++) {
    current = mapRanges(current, transactions[i].mapping)
  }
  return current
}

/** Extracts document ranges touched by all steps in one transaction. */
export function stepChangedRanges(tr: Transaction): PositionRange[] {
  const ranges: PositionRange[] = []
  const docSize = tr.doc.content.size
  for (let i = 0; i < tr.steps.length; i++) {
    const step = tr.steps[i]
    const tail = tr.mapping.slice(i + 1)
    let mapped = false
    step.getMap().forEach((_oldStart, _oldEnd, newStart, newEnd) => {
      mapped = true
      ranges.push({ from: tail.map(newStart, -1), to: tail.map(newEnd, 1) })
    })
    if (mapped) continue

    if (step instanceof AddMarkStep || step instanceof RemoveMarkStep) {
      ranges.push({ from: tail.map(step.from, -1), to: tail.map(step.to, 1) })
    } else if (
      step instanceof AttrStep
      || step instanceof AddNodeMarkStep
      || step instanceof RemoveNodeMarkStep
    ) {
      ranges.push({
        from: tail.map(step.pos, -1),
        to: tail.map(step.pos + 1, 1),
      })
    } else if (!(step instanceof DocAttrStep)) {
      return [{ from: 0, to: docSize }]
    }
  }
  return ranges
}

/** Returns whether `[from, to]` intersects any range in `ranges`. */
export function rangesOverlap(
  from: number,
  to: number,
  ranges: readonly PositionRange[],
): boolean {
  for (const range of ranges) {
    if (from <= range.to && to >= range.from) return true
  }
  return false
}
