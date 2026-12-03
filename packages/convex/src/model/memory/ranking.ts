import type { MemoryExcerpt } from '../../validators/memories'

const stop = new Set(
  ('a an the this that those is are was were do did does be have has for to at on in off '
    + 'of it me my i our we you your and or but so what which who where why when how would could should '
    + 'can tell please remember about there been previously again they them')
    .split(' '),
)

export function keywordQuery(text: string) {
  const tokens = text.toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []
  return [...new Set(tokens.filter(t => t.length > 1 && !stop.has(t)))].slice(0,
    16).join(' ')
}

/** Keep semantically close candidates only; E5 cosine scores have a high baseline. */
export function semanticMatches<T extends { _score: number }>(hits: T[]) {
  const floor = Math.max(0.775, (hits[0]?._score ?? 0) - 0.03)
  return hits.filter(hit => hit._score >= floor)
}

/** Fuse lexical and semantic ranks without comparing their raw scores. */
export function rankMemories(lists: MemoryExcerpt[][]) {
  const scores = new Map<string, { record: MemoryExcerpt; score: number }>()
  for (const list of lists) {
    list.forEach((record, rank) => {
      const match = scores.get(record.id) ?? { record, score: 0 }
      match.score += 1 / (10 + rank)
      scores.set(record.id, match)
    })
  }
  return [...scores.values()].sort((a, b) => b.score - a.score).map(hit =>
    hit.record
  )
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
