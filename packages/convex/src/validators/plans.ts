import { type Infer, v } from 'convex/values'

export const planStatusValidator = v.union(
  v.literal('draft'),
  v.literal('approved'),
)

export type PlanStatus = Infer<typeof planStatusValidator>

/** A session’s editable plan and completion status. */
export const planSchema = v.object({
  sessionId: v.id('sessions'),
  content: v.string(),
  status: planStatusValidator,
  /** Marks the user's edits. */
  dirty: v.optional(v.boolean()),
  updatedAt: v.number(),
  currentPresentationId: v.optional(v.id('planPresentations')),
})

export const planPresentationSchema = v.object({
  sessionId: v.id('sessions'),
  messageId: v.id('messages'),
  version: v.number(),
  streamId: v.optional(v.id('streams')),
  content: v.string(),
  revision: v.number(),
  status: planStatusValidator,
  callIds: v.array(v.string()),
})

export const planRevisionArgs = {
  presentationId: v.id('planPresentations'),
  revision: v.number(),
}

export const planRevisionValidator = v.object(planRevisionArgs)
export type PlanRevision = Infer<typeof planRevisionValidator>

export const editPlanReviewValidator = v.object({
  ...planRevisionArgs,
  content: v.string(),
})
export type EditPlanReview = Infer<typeof editPlanReviewValidator>

export const updateSessionPlanValidator = v.object({
  sessionId: v.id('sessions'),
  content: v.string(),
  review: v.optional(planRevisionValidator),
})

export const planExecutionValidator = v.object({
  streamId: v.id('streams'),
  generation: v.number(),
  toolCallId: v.string(),
})

export type PlanExecution = Infer<typeof planExecutionValidator>

export const writePlanExecutionValidator = v.object({
  ...planExecutionValidator.fields,
  content: v.string(),
})

export const editPlanExecutionValidator = v.object({
  ...planExecutionValidator.fields,
  edits: v.array(v.object({ oldText: v.string(), newText: v.string() })),
})
