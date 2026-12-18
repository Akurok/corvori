import { useAccountId } from '@/hooks/account-scope'
import { useFullscreenView } from '@/hooks/fullscreen'
import { type AskPart, isPendingQuestion } from '@/lib/chat/ask-tool'
import { clearQuestionDraft, questionDraftKey } from '@/lib/chat/question-draft-store'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useEffect, useRef, useState } from 'react'

import { COMPOSER_FULLSCREEN_ID } from './composer-editor'
import { useChatMessage } from './messages'
import { useStreamProcessingMessageId } from './stream'

export type PendingAnswer = {
  sessionId: Id<'sessions'>
  part: AskPart
  draftKey: string
}

/** Tracks visibility for the current question without changing its draft. */
export function useAnswerReview(
  sessionId: Id<'sessions'> | undefined,
  awaitingAnswer: boolean,
) {
  const processingMessageId = useStreamProcessingMessageId()
  const { message } = useChatMessage(awaitingAnswer ? processingMessageId ?? '' : '')
  const part = message?.parts.find(isPendingQuestion)
  const request: PendingAnswer | undefined = sessionId && part
    ? { sessionId, part, draftKey: questionDraftKey(sessionId, part.toolCallId) }
    : undefined
  const draftKey = request?.draftKey
  const fullscreen = useFullscreenView(COMPOSER_FULLSCREEN_ID)
  const [hiddenKey, setHiddenKey] = useState<string>()
  if (hiddenKey && (!awaitingAnswer || (draftKey && draftKey !== hiddenKey))) {
    setHiddenKey(undefined)
  }

  useSupersededDraftCleanup(sessionId, draftKey, awaitingAnswer)

  return {
    request,
    hidden: draftKey !== undefined && draftKey === hiddenKey,
    hide: () => setHiddenKey(draftKey),
    reopen: () => {
      setHiddenKey(undefined)
      if (fullscreen.active) fullscreen.exit()
    },
  }
}

/** Clears a superseded draft while the turn is still waiting for answers. */
function useSupersededDraftCleanup(
  sessionId: string | undefined,
  draftKey: string | undefined,
  awaitingAnswer: boolean,
) {
  const userId = useAccountId()
  const previous = useRef<{ sessionId: string; draftKey: string } | null>(null)

  useEffect(() => {
    if (!awaitingAnswer || !sessionId) {
      // Submission can optimistically resume the turn before it succeeds.
      previous.current = null
      return
    }
    if (!draftKey) return

    const last = previous.current
    if (last?.sessionId === sessionId && draftKey !== last.draftKey) {
      clearQuestionDraft(userId, last.draftKey)
    }
    previous.current = { sessionId, draftKey }
  }, [awaitingAnswer, draftKey, sessionId, userId])
}
