import type { Id } from '@cv/convex/_generated/dataModel'
import { EXIT_PLAN_PART_TYPE } from '@cv/core/tool-names'
import { isPlanPresentationPart, readApprovedPlan } from '@cv/core/utils/presented-plan'
import type { ToolUIPart } from 'ai'

import { hasToolFailed } from './parts'

type PlanCall = ToolUIPart & { presentedPlan?: string; outputRef?: string }

export type PresentedPlan =
  | { kind: 'markdown'; content: string }
  | { kind: 'stored' }
  | { kind: 'review'; id: Id<'planPresentations'> }

export type PendingPlan = { messageId: string; content: string }

/** Finds presentations that still read from the active session plan. */
export function needsPendingPlan(part: { type: string }): boolean {
  if (part.type !== EXIT_PLAN_PART_TYPE) return false
  const call = part as PlanCall
  return !call.presentedPlan && (
    call.state === 'approval-requested' || call.state === 'approval-responded'
    || call.state === 'output-denied'
  )
}

/** Resolves the presentation independently of the tool call's work row. */
export function presentedPlanFor(
  part: { type: string },
  pendingContent: string | undefined,
  toolErrors: readonly string[] | undefined,
): PresentedPlan | undefined {
  if (isPlanPresentationPart(part)) {
    return { kind: 'review', id: part.presentationId as Id<'planPresentations'> }
  }
  if (part.type !== EXIT_PLAN_PART_TYPE) return
  const call = part as PlanCall
  const failed = hasToolFailed(call, toolErrors?.includes(call.toolCallId))
  if (call.state === 'output-available' && !failed) {
    if (call.outputRef) return { kind: 'stored' }
    const content = readApprovedPlan(call.output)
    if (content) return { kind: 'markdown', content }
  }

  const content = call.presentedPlan
    ?? (needsPendingPlan(call) ? pendingContent : undefined)
  if (content?.trim()) return { kind: 'markdown', content }
}
