import type { Doc } from '@cv/convex/_generated/dataModel'
import type { MemoryChange } from '@cv/convex/validators/memories'
import { generateId } from '@cv/core/utils/id'

/** One pending change per saved ID or temporary key for a new memory. */
export type MemoryDraft = Record<string, MemoryChange>
export type MemoryItem = {
  key: string
  value: Exclude<MemoryChange, { kind: 'delete' }>
  originalText?: string
}

export function addMemory(draft: MemoryDraft, text: string): MemoryDraft {
  return { ...draft, [generateId()]: { kind: 'add', text: text.trim() } }
}

/** Fold repeated edits into the original revision, or drop a reverted change. */
export function stageMemory(
  draft: MemoryDraft,
  { key, value, originalText }: MemoryItem,
  text: string | null,
): MemoryDraft {
  const next = { ...draft }
  if (text === null) {
    if (value.kind === 'add') delete next[key]
    else next[key] = { kind: 'delete', id: value.id, revision: value.revision }
  } else if (text.trim() === originalText) {
    delete next[key]
  } else {
    next[key] = { ...value, text: text.trim() }
  }
  return next
}

/** Overlay changes on live pages. Semantic results use only saved vector hits. */
export function memoryItems(
  records: Doc<'agentMemories'>[],
  draft: MemoryDraft,
  keyword?: string,
) {
  const rows: MemoryItem[] = []
  const pending = new Map(Object.entries(draft))
  for (const { _id: key, text, revision } of records) {
    const value = pending.get(key) ?? { kind: 'edit', id: key, text, revision }
    pending.delete(key)
    if (value.kind === 'delete') continue
    if (keyword && draft[key] && !matches(value.text, keyword)) continue
    rows.push({ key, value, originalText: text })
  }

  if (keyword === undefined) return rows
  for (const [key, value] of pending) {
    if (value.kind === 'delete') continue
    if (keyword && !matches(value.text, keyword)) continue
    rows.unshift({ key, value })
  }
  return rows
}

function matches(text: string, keyword: string) {
  const lower = text.toLowerCase()
  return keyword.toLowerCase().split(/\s+/).every(word => lower.includes(word))
}
