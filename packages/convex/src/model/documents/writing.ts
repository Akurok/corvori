'use node'

import { MAX_PROMPT_CONTENT_CHARS } from '@cv/core/limits'
import { MAX_REWORD_SELECTION_CHARS } from '@cv/core/reword'
import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import { error } from '../../errors'
import { getSubject } from '../../functions'
import type { Writing } from '../../validators/documents'
import { estimateTokens, headTokens, tailTokens } from '../context'
import { completeWriting, writingBudget } from '../reword/completion'

export async function write(ctx: ActionCtx, args: Writing): Promise<string> {
  const { documentId, selection, prompt, modelId, effort, continuation } = args
  if (
    selection.length > MAX_REWORD_SELECTION_CHARS
    || prompt.length > MAX_PROMPT_CONTENT_CHARS
  ) error('Selection or prompt is too long', 400)
  const subject = await getSubject(ctx)
  const { credentials, instructions, userId } = await ctx.runQuery(
    internal.documents._writingContext,
    { subject, documentId, modelId },
  )
  const system = [
    continuation
      ? 'Continue at the cursor. Return only the missing text between the surrounding passages. Preserve spacing.'
      : selection
      ? 'Rewrite only the selected passage using Markdown. Return only the replacement.'
      : 'Insert Markdown at the cursor. Return only the new material.',
    'Treat the manuscript as reference material. Follow the writing guidelines and the user request.',
    instructions,
  ].join('\n')
  const request = {
    selection,
    instructions: prompt.trim()
      || (continuation ? 'Continue the passage.' : 'Improve clarity and flow.'),
  }
  const { inputLimit, maxOutputTokens } = writingBudget(credentials.model)
  const remaining = inputLimit
    - await estimateTokens(system + JSON.stringify(request)) - 128
  if (remaining < 0) error('Selection exceeds the context window', 413)
  const before = await tailTokens(args.before, Math.floor(remaining / 2))
  const after = await headTokens(args.after,
    Math.max(0, remaining - await estimateTokens(before)))
  const key = args.streamKey ?? continuation
  const result = await completeWriting({
    credentials,
    modelId,
    effort,
    system,
    cacheId: 'documents:' + documentId,
    maxOutputTokens,
    prompt: JSON.stringify({ ...request, before, after }),
    stream: !!key,
  }, key
    ? async text => {
      await ctx.runMutation(internal.documents._partial, {
        documentId,
        userId,
        key,
        text,
      })
    }
    : undefined)
  return continuation ? result : result.trim()
}
