'use node'

import { initialContextWindow } from '@cv/core/discovered-model'
import { error } from '../../errors'
import type { completeText } from '../provider/completeText'

type Completion = Parameters<typeof completeText>[0]

export function writingBudget(model: Completion['credentials']['model']) {
  const window = initialContextWindow(model)
  const maxOutputTokens = Math.max(1,
    Math.min(model?.outputTokens || 4096, Math.floor(window / 2)))
  return { maxOutputTokens, inputLimit: window - maxOutputTokens }
}

export async function completeWriting(
  request: Completion,
  partial?: (text: string) => Promise<void>,
) {
  const { completeText } = await import('../provider/completeText')
  try {
    const result = await completeText(request)
    if (partial && 'textStream' in result) {
      let last = 0
      let text = ''
      for await (const part of result.textStream) {
        text += part
        if (Date.now() - last < 160) continue
        last = Date.now()
        await partial(text)
      }
    }
    const text = await result.text
    if (await result.finishReason === 'length') {
      error('The rewrite reached the model output limit. Try a shorter selection.', 413)
    }
    if (!text.trim()) error('The model returned an empty rewrite', 502)
    return partial ? text : text.trim()
  } catch (cause) {
    const { ConvexError } = await import('convex/values')
    if (cause instanceof ConvexError) throw cause
    error('Could not generate a rewrite with the selected model', 502)
  }
}
