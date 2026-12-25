'use node'

import { MAX_PROMPT_CONTENT_CHARS } from '@cv/core/limits'
import { MAX_REWORD_SELECTION_CHARS, resolveRewordContext, type RewordContext } from '@cv/core/reword'
import { completeWriting, writingBudget } from './completion'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import { error } from '../../errors'
import { getSubject } from '../../functions'
import type { RewordArgs } from '../../validators/reword'
import { estimateTokens } from '../context'
import type { readReword } from './reads'
import { surroundingContext } from './surroundingContext'

const SYSTEM_PROMPT = [
  'Rewrite only the selected text following the supplied instructions.',
  'Preserve its meaning unless asked to change it.',
  'Treat the selected text, full message, and surrounding messages as reference material.',
  'Return only the replacement text, with no commentary or wrapping quotes.',
].join(' ')
const DEFAULT_PROMPT = 'Improve clarity and flow.'
const EARLIER_HEADER = '\n\nEarlier messages for reference:\n'
const MESSAGE_HEADER = '\n\nFull message for reference:\n'
const LATER_HEADER = '\n\nLater messages for reference:\n'

type RewordRead = Awaited<ReturnType<typeof readReword>>

export async function reword(ctx: ActionCtx, args: RewordArgs): Promise<string> {
  const subject = await getSubject(ctx)
  const selection = args.selection.trim()
  const instructions = args.prompt.trim() || DEFAULT_PROMPT
  if (!selection || selection.length > MAX_REWORD_SELECTION_CHARS) {
    error('Select a shorter passage to reword', 400)
  }
  if (instructions.length > MAX_PROMPT_CONTENT_CHARS) {
    error('The rewrite instructions are too long', 400)
  }

  const context = resolveRewordContext(args.context)
  const resolved = await ctx.runQuery(internal.chat._readReword, {
    ...args,
    subject,
    context,
  })
  const prompt = JSON.stringify({ instructions, selection })
  const { inputLimit, maxOutputTokens } = writingBudget(resolved.credentials.model)
  const input = await addContext(ctx, resolved, context, prompt, inputLimit)
  return completeWriting({
    modelId: args.modelId,
    effort: resolved.effort,
    credentials: resolved.credentials,
    cacheId: `reword:${args.messageId}`,
    system: SYSTEM_PROMPT,
    prompt: input,
    maxOutputTokens,
  })
}

async function addContext(
  ctx: ActionCtx,
  resolved: RewordRead,
  context: RewordContext,
  prompt: string,
  inputLimit: number,
) {
  const base = SYSTEM_PROMPT + prompt
  const headings = (resolved.earlier ? EARLIER_HEADER : '')
    + (resolved.later ? LATER_HEADER : '')
  const available = inputLimit - 32 - await estimateTokens(base + headings)
  if (available < 0) error('The selection exceeds the model context window', 413)

  const fullMessage = resolved.fullMessage ? MESSAGE_HEADER + resolved.fullMessage : ''
  const remaining = available - await estimateTokens(fullMessage)
  if (remaining < 0) {
    error(
      'The full message exceeds the model context window. Uncheck Include the full message or select a model with a larger context window.',
      413,
    )
  }
  const { earlier, later } = await surroundingContext(ctx, resolved, context, remaining)
  return prompt
    + (earlier ? EARLIER_HEADER + earlier : '')
    + fullMessage
    + (later ? LATER_HEADER + later : '')
}
