const openStates = new Map<string, boolean>()
let openKeys = new Set<string>()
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
  getOpenKeys: () => openKeys as ReadonlySet<string>,
  set(keys: Iterable<string>, open: boolean) {
    let next: Set<string> | undefined
    for (const key of keys) {
      if (openStates.get(key) === open) continue
      openStates.set(key, open)
      next ??= new Set(openKeys)
      if (open) next.add(key)
      else next.delete(key)
    }
    if (next) {
      openKeys = next
      listeners.forEach((listener) => listener())
    }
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
