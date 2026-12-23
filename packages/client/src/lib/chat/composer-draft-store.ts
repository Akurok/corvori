import { useAccountId } from '@/hooks/account-scope'
import { normalizeParagraphLines } from '@/lib/tiptap/markdown-lines'
import { APP_ID } from '@cv/core/const'
import type { JSONContent } from '@tiptap/core'
import { useLayoutEffect, useMemo } from 'react'

import { debounce } from '../utils'
import { createDraftStore } from './text-draft-store'
import type { ReplyTarget } from './types'

/** Draft key for the composer outside of any session. */
export const NO_SESSION_DRAFT_KEY = '@new-chat'

const SAVE_DEBOUNCE_MS = 300

type DraftContents = {
  document?: JSONContent
  replyTo?: ReplyTarget
  replyQuotes?: readonly ReplyTarget[]
}

export const composerDraftStore = createDraftStore<DraftContents>(
  `${APP_ID}-composer-drafts`,
  NO_SESSION_DRAFT_KEY,
)

/** Updates one part of the draft without overwriting the other. */
export function updateComposerDraft(userId: string, key: string, patch: DraftContents) {
  composerDraftStore(userId).update(key, (current) => {
    const next = { ...current, ...patch }
    const unchanged = next.document === current?.document
      && next.replyTo === current?.replyTo
      && next.replyQuotes === current?.replyQuotes
    if (unchanged) return current
    return next.document || next.replyTo || next.replyQuotes ? next : undefined
  })
}

type DraftDocumentSource =
  | JSONContent
  | undefined
  | (() => JSONContent | undefined)

type ComposerDraft = {
  /** Current persisted editor document. */
  read: () => JSONContent | undefined
  /** Debounced autosave (accepts a lazy reader to avoid serializing on every keystroke). */
  save: (document: DraftDocumentSource) => void
  /** Clear the editor document and cancel any pending autosave. */
  clear: () => void
  /** Persists the latest editor contents under the destination key. */
  moveTo: (destination: string, document: JSONContent | undefined) => void
}

/** Provides draft accessors for a session or the new-chat composer. */
export function useComposerDraft(key: string | undefined): ComposerDraft {
  const userId = useAccountId()
  const store = useMemo(() => composerDraftStore(userId), [userId])
  const debouncedSave = useMemo(
    () =>
      debounce((source: DraftDocumentSource) => {
        if (!key) return
        const document = typeof source === 'function' ? source() : source
        updateComposerDraft(userId, key, { document })
      }, SAVE_DEBOUNCE_MS),
    [key, userId],
  )

  // Flush synchronously before a session switch reads the next session's draft.
  useLayoutEffect(() => {
    window.addEventListener('pagehide', debouncedSave.flush)
    return () => {
      window.removeEventListener('pagehide', debouncedSave.flush)
      debouncedSave.flush()
    }
  }, [debouncedSave])

  return useMemo(
    () => ({
      read: () => (key ? normalizeParagraphLines(store.read(key)?.document) : undefined),
      save: debouncedSave,
      clear: () => {
        debouncedSave.cancel()
        if (key) updateComposerDraft(userId, key, { document: undefined })
      },
      moveTo: (destination, document) => {
        debouncedSave.cancel()
        const draft = key ? store.read(key) : undefined
        const { replyTo, replyQuotes } = draft ?? {}
        const next = document || replyTo || replyQuotes
          ? { document, replyTo, replyQuotes }
          : undefined
        store.write(destination, next)
        if (key && key !== destination) store.clear(key)
      },
    }),
    [key, debouncedSave, store, userId],
  )
}
