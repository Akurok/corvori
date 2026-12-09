import type { LanguageModelV3, LanguageModelV4 } from '@ai-sdk/provider'
import type { LanguageModel, LanguageModelMiddleware } from 'ai'

/** Applies ordinary AI SDK middleware. */
export async function withMiddleware(
  model: LanguageModel,
  middleware: LanguageModelMiddleware | LanguageModelMiddleware[],
): Promise<LanguageModelV4> {
  const { wrapLanguageModel } = await import('ai')
  return wrapLanguageModel({
    model: model as LanguageModelV3,
    middleware,
  })
}
