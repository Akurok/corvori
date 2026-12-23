import { createAccountLocalStorage } from '../local-storage-store'
import { boundedEntryPatch } from './bounded-entries'

const MAX_ENTRIES = 100

/** Retains the 100 most recent drafts per user, plus an optional protected draft. */
export function createDraftStore<T extends object>(
  storageKey: string,
  protectedKey?: string,
) {
  type Drafts = Record<string, (T & { updatedAt: number }) | undefined>
  const accountStore = createAccountLocalStorage<Drafts>(storageKey)
  return (userId: string) => {
    const store = accountStore(userId)
    const clear = (key: string) => store.set({ [key]: undefined })

    function update(key: string, change: (draft: T | undefined) => T | undefined) {
      store.update((current) => {
        const draft = change(current[key])
        if (draft === current[key]) return {}
        if (!draft) return { [key]: undefined }

        const entry = { ...draft, updatedAt: Date.now() }
        return boundedEntryPatch(current, key, entry, MAX_ENTRIES, protectedKey)
      })
    }

    return {
      read: (key: string): T | undefined => store.get()[key],
      subscribe: store.subscribe,
      clear,
      update,
      write: (key: string, draft: T | undefined) => update(key, () => draft),
    }
  }
}

export function createTextDraftStore(storageKey: string) {
  const accountStore = createDraftStore<{ text: string }>(storageKey)
  return (userId: string) => {
    const store = accountStore(userId)
    return {
      clear: store.clear,
      read: (key: string) => store.read(key)?.text ?? '',
      write: (key: string, text: string) =>
        store.write(key, text.trim() ? { text } : undefined),
    }
  }
}
