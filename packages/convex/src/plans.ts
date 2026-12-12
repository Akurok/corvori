import * as ToolNames from '@cv/core/tool-names'
import { v } from 'convex/values'

import { internalMutation, internalQuery } from './_generated/server'
import { error } from './errors'
import { authMutation, authQuery } from './functions'
import { readPresentation } from './model/planPresentationParts'
import * as Presentations from './model/planPresentations'
import * as Plans from './model/plans'
import * as V from './validators/plans'

export const get = authQuery({
  args: { sessionId: v.id('sessions') },
  handler: Plans.get,
})

export const update = authMutation({
  args: V.updateSessionPlanValidator.fields,
  handler: async (ctx, { sessionId, content, review }) => {
    if (!review) return Plans.update(ctx, { sessionId, content })
    const { currentPresentationId } = await Plans.get(ctx, { sessionId }) ?? {}
    if (currentPresentationId !== review.presentationId) {
      error('This plan has changed. Reopen it and try again.', 409)
    }
    await Presentations.editReview(ctx, { ...review, content })
  },
})

export const remove = authMutation({
  args: { sessionId: v.id('sessions') },
  handler: Plans.removePlan,
})

export const review = authQuery({
  args: { presentationId: v.id('planPresentations') },
  handler: Presentations.getReview,
})

export const editReview = authMutation({
  args: V.editPlanReviewValidator.fields,
  handler: Presentations.editReview,
})

export const approveReview = authMutation({
  args: V.planRevisionValidator.fields,
  handler: Presentations.approveReview,
})

export const _readPresentation = internalQuery({
  args: { id: v.string() },
  handler: async (ctx, { id }) => {
    const snapshot = await readPresentation(ctx, id)
    return snapshot ? { content: snapshot.content, status: snapshot.status } : null
  },
})

export const _writePresentation = internalMutation({
  args: V.writePlanExecutionValidator.fields,
  handler: Presentations.applyToolChange,
})

export const _editPresentation = internalMutation({
  args: V.editPlanExecutionValidator.fields,
  handler: Presentations.applyToolChange,
})

export const _get = internalQuery({
  args: { sessionId: v.id('sessions') },
  handler: (ctx, { sessionId }) => Plans.getBySession(ctx, sessionId),
})

export const _applyModeTransition = internalMutation({
  args: {
    sessionId: v.id('sessions'),
    toolName: v.union(
      v.literal(ToolNames.ENTER_PLAN_MODE_TOOL_NAME),
      v.literal(ToolNames.EXIT_PLAN_MODE_TOOL_NAME),
    ),
  },
  handler: (ctx, { sessionId, toolName }) =>
    Plans.applyModeTransition(ctx, sessionId, toolName),
})
