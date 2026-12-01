const openStates = new Map<string, boolean>()
const listeners = new Set<() => void>()

export const toolExpansion = {
  subscribe(listener: () => void) {
    listeners.add(listener)
    return () => {
      listeners.delete(listener)
    }
  },
  get(key: string) {
    return openStates.get(key)
  },
  set(keys: Iterable<string>, open: boolean) {
    let changed = false
    for (const key of keys) {
      if (openStates.get(key) === open) continue
      openStates.set(key, open)
      changed = true
    }
    if (changed) listeners.forEach((listener) => listener())
  },
}

export function toolBlockKey(messageId: string, toolCallId: string) {
  return JSON.stringify(['tool', messageId, toolCallId])
}

export function reportBlockKey(messageId: string, jobId: string) {
  return JSON.stringify(['report', messageId, jobId])
}

/** Opens a tool block from navigation or a live input request. */
export function openToolBlock(messageId: string, toolCallId?: string) {
  if (toolCallId) toolExpansion.set([toolBlockKey(messageId, toolCallId)], true)
}
