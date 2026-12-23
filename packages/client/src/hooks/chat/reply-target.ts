import { useAccountId } from '@/hooks/account-scope'
import type { ComposerHandle } from '@/hooks/chat/composer-editor'
import type { ReplyTarget } from '@/lib/chat'
import { composerDraftStore } from '@/lib/chat/composer-draft-store'
import {
  getReplyTargets,
  removeReplyTarget,
} from '@/lib/chat/reply-target-store'
import { useCallback, useEffect, useSyncExternalStore } from 'react'

/** The references shown above the session's draft. */
export function useComposerReply(
  sessionId: string | undefined,
  composerRef: React.RefObject<ComposerHandle | null>,
) {
  const userId = useAccountId()
  const targets = useSyncExternalStore(
    composerDraftStore(userId).subscribe,
    () => getReplyTargets(userId, sessionId),
    () => undefined,
  )

  // Bring the composer forward once a reply starts
  useEffect(() => {
    if (!targets) return
    const frame = requestAnimationFrame(() =>
      composerRef.current?.focus({ preventScroll: true }),
    )
    return () => cancelAnimationFrame(frame)
  }, [targets, composerRef])

  const cancel = useCallback((target: ReplyTarget) => {
    if (sessionId) removeReplyTarget(userId, sessionId, target)
    composerRef.current?.focus({ preventScroll: true })
  }, [userId, sessionId, composerRef])

  return { targets, cancel }
}
