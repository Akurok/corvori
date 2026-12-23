import { type Infer, v } from 'convex/values'

export const providerContinuityValueValidator = v.object({
  token: v.string(),
  authRevision: v.string(),
})

export const providerContinuityScopeValidator = v.object({
  providerId: v.string(),
  ownerId: v.string(),
  connectionId: v.string(),
  model: v.string(),
  cacheKeyHash: v.string(),
  messageId: v.id('messages'),
})

export type ProviderContinuityScope = Infer<typeof providerContinuityScopeValidator>

export const providerContinuityValidator = v.object({
  scope: providerContinuityScopeValidator,
  value: v.optional(providerContinuityValueValidator),
})
