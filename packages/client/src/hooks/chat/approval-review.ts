import { useCachedQuery } from '@/hooks/convex-cache'
import { useFullscreenView } from '@/hooks/fullscreen'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import { APPROVAL_REVIEW_PARAM } from '@cv/core/notification-actions'
import { useMutation } from 'convex/react'
import { useEffect, useState } from 'react'
import { useLocation, useSearch } from 'wouter'

import { COMPOSER_FULLSCREEN_ID } from './composer-editor'
import { useActiveSession, useActiveSessionId } from './session'
import { approvalPartKey, usePendingToolApproval } from './tool-approval'

type ApprovalReviewOptions = {
  awaitingApproval: boolean
  awaitingAnswer: boolean
  canApproveTools: boolean
  composerDocked: boolean
  composerIdle: boolean
  reviewBlocked: boolean
}

/** Opens the requested approval or offers the first pending request. */
export function useApprovalReview({
  awaitingApproval,
  awaitingAnswer,
  canApproveTools,
  composerDocked,
  composerIdle,
  reviewBlocked,
}: ApprovalReviewOptions) {
  const activeSessionId = useActiveSessionId()
  const session = useActiveSession()
  const subagent = Boolean(session?.parent)
  const [, navigate] = useLocation()
  const target = new URLSearchParams(useSearch()).get(APPROVAL_REVIEW_PARAM)
  const fullscreen = useFullscreenView(COMPOSER_FULLSCREEN_ID)
  const [trackedSessionId, setTrackedSessionId] = useState(activeSessionId)
  const [requestedKey, setRequestedKey] = useState<string>()
  const [hiddenKeys, setHiddenKeys] = useState(() => new Set<string>())
  if (trackedSessionId !== activeSessionId) {
    setTrackedSessionId(activeSessionId)
    if (requestedKey !== undefined) setRequestedKey(undefined)
    if (hiddenKeys.size > 0) setHiddenKeys(new Set())
  }

  const stopSubagent = useMutation(api.subagents.stop)

  const childApprovals = useCachedQuery(
    api.subagents.pendingApprovals,
    session && !subagent && canApproveTools
      ? { sessionId: session._id }
      : 'skip',
  )
  const childApproval = !awaitingApproval && !awaitingAnswer
    ? childApprovals?.[0]
    : undefined
  const request = usePendingToolApproval({
    childApproval,
    awaitingApproval,
    canApproveTools,
    target,
  })

  const reviewFromLink = Boolean(
    target && request && approvalPartKey(request.part) === target,
  )
  const requestedReview = Boolean(request && request.key === requestedKey)
  const manualReview = requestedReview || reviewFromLink
  // A rolled-back decision should go through the idle check again.
  if (requestedKey && !requestedReview) setRequestedKey(undefined)

  const { active, exit } = fullscreen
  useEffect(() => {
    if (reviewFromLink && active) exit()
  }, [reviewFromLink, active, exit])

  const autoReview = request && composerDocked && composerIdle
    && !hiddenKeys.has(request.key)
  const showWhileAnswering = !awaitingAnswer || reviewFromLink
  const canOpenReview = !reviewBlocked && showWhileAnswering && !fullscreen.active
  const showApproval = Boolean(
    request && (subagent || (canOpenReview && (manualReview || autoReview))),
  )

  function review() {
    if (!request) return
    if (hiddenKeys.has(request.key)) {
      const next = new Set(hiddenKeys)
      next.delete(request.key)
      setHiddenKeys(next)
    }
    setRequestedKey(request.key)
    if (fullscreen.active) fullscreen.exit()
  }

  function hide() {
    if (!request) return
    setHiddenKeys((keys) => new Set(keys).add(request.key))
    setRequestedKey(undefined)
    if (reviewFromLink) {
      const url = new URL(window.location.href)
      url.searchParams.delete(APPROVAL_REVIEW_PARAM)
      navigate(url.pathname + url.search + url.hash, { replace: true })
    }
  }

  function abortChild() {
    if (!session || !childApproval) return
    void stopSubagent({
      sessionId: session._id,
      childSessionId: childApproval.sessionId,
    }).catch(toastError)
  }

  return {
    request,
    childApproval,
    showApproval,
    showReviewButton: Boolean(request && !showApproval && !subagent),
    fullscreen: fullscreen.active,
    focusOnOpen: subagent || manualReview,
    review,
    hide,
    abortChild,
  }
}
