import { EXEC_TOOL_PART_TYPE } from '@cv/core/tool-names'
import type { Id } from '../../_generated/dataModel'
import type { ScriptPart } from './parts'

export type StoredExecResult = {
  number: number
  storageId: Id<'_storage'>
}

/** Preserve stores committed while an action held an older journal snapshot. */
export function preserveStoredExecResults(previous: unknown[], next: unknown[]) {
  const saved = new Map<string, ScriptPart>()
  for (const part of previous as ScriptPart[]) {
    if (part?.type === EXEC_TOOL_PART_TYPE && part.toolCallId && part.storedExecResults?.length) {
      saved.set(part.toolCallId, part)
    }
  }
  if (!saved.size) return next

  return (next as ScriptPart[]).map(part => {
    if (part?.type !== EXEC_TOOL_PART_TYPE || !part.toolCallId) return part
    const stored = saved.get(part.toolCallId)
    if (!stored?.storedExecResults || stored.cellId !== part.cellId) return part
    if (stored.storedExecResults.length <= (part.storedExecResults?.length ?? 0)) return part
    return { ...part, storedExecResults: stored.storedExecResults }
  })
}
