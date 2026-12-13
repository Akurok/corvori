import type { MemoryExcerpt } from '../../validators/memories'

/** Keep semantically close candidates only. */
export function semanticMatches<T extends { _score: number }>(
  hits: T[],
  settings: { floor: number; spread: number },
) {
  const floor = Math.max(settings.floor, (hits[0]?._score ?? 0) - settings.spread)
  return hits.filter(hit => hit._score >= floor)
}

export function recallExcerpts(records: MemoryExcerpt[]) {
  let remaining = 2000
  const result: MemoryExcerpt[] = []
  for (const record of records.slice(0, 3)) {
    if (!remaining) break
    const text = record.text.slice(0, remaining)
    result.push({ ...record, text })
    remaining -= text.length
  }
  return result
}
