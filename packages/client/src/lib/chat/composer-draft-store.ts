import { useAccountId } from '@/hooks/account-scope'
import { APP_ID } from '@cv/core/const'
import type { JSONContent } from '@tiptap/core'
import { useEffect, useMemo } from 'react'

import { debounce } from '../utils'
import { createDraftStore } from './text-draft-store'

/** Draft key for the composer outside of any session. */
export const NO_SESSION_DRAFT_KEY = '@new-chat'

const SAVE_DEBOUNCE_MS = 300

const accountStore = createDraftStore<{ document: JSONContent }>(
  `${APP_ID}-composer-drafts`,
  NO_SESSION_DRAFT_KEY,
)

type ComposerDraft = {
  /** Current persisted editor document. */
  read: () => JSONContent | undefined
  /** Debounced autosave. */
  save: (document: JSONContent | undefined) => void
  /** Drop the draft and cancel any pending autosave. */
  clear: () => void
  /** Persists the latest editor contents under the destination key. */
  moveTo: (destination: string, document: JSONContent | undefined) => void
}

/** Provides draft accessors for a session or the new-chat composer. */
export function useComposerDraft(key: string | undefined): ComposerDraft {
  const userId = useAccountId()
  const store = useMemo(() => accountStore(userId), [userId])
  const debouncedSave = useMemo(
    () =>
      debounce((document: JSONContent | undefined) => {
        if (key) store.write(key, document && { document })
      }, SAVE_DEBOUNCE_MS),
    [key, store],
  )

  useEffect(() => {
    window.addEventListener('pagehide', debouncedSave.flush)
    return () => {
      window.removeEventListener('pagehide', debouncedSave.flush)
      debouncedSave.cancel()
    }
  }, [debouncedSave])

  return useMemo(
    () => ({
      read: () => (key ? store.read(key)?.document : undefined),
      save: debouncedSave,
      clear: () => {
        debouncedSave.cancel()
        if (key) store.clear(key)
      },
      moveTo: (destination, document) => {
        debouncedSave.cancel()
        store.write(destination, document && { document })
        if (key && key !== destination) store.clear(key)
      },
    }),
    [key, debouncedSave, store],
  )
}
