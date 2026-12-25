'use node'

import { addCacheUsage, resolveCacheUsage } from '@cv/core/cache-usage'
import { needsCorrection, reconcileOverlap, type WritingReport, type WritingResult } from '@cv/core/document-writing'
import { MAX_PROMPT_CONTENT_CHARS } from '@cv/core/limits'
import { MAX_REWORD_SELECTION_CHARS, REWORD_CONTEXT_STOPS } from '@cv/core/reword'
import type { LanguageModelUsage } from 'ai'
import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import { error } from '../../errors'
import { getSubject } from '../../functions'
import type { Generation } from '../../validators/documents'
import type { completeText } from '../provider/completeText'
import { chunkReader } from './writingBlocks'
import { buildWritingPrompt } from './writingPrompt'

function validate(args: Generation) {
  if (
    args.selection.length > MAX_REWORD_SELECTION_CHARS
    || args.prompt.length > MAX_PROMPT_CONTENT_CHARS
  ) error('Selection or prompt is too long')
  for (const limit of [args.before, args.after]) {
    if (!REWORD_CONTEXT_STOPS.some(stop => stop === limit)) error('Invalid context limit')
  }
  for (const point of [args.from, args.to, args.anchor]) {
    if (point && (!Number.isSafeInteger(point.offset) || point.offset < 0)) {
      error('Invalid position')
    }
  }
}

function record(report: WritingReport, usage: LanguageModelUsage) {
  report.attempts++
  report.cache = addCacheUsage(report.cache, resolveCacheUsage(usage))
  if (usage.inputTokens !== undefined) {
    report.inputTokens = (report.inputTokens ?? 0) + usage.inputTokens
  }
  if (usage.outputTokens !== undefined) {
    report.outputTokens = (report.outputTokens ?? 0) + usage.outputTokens
  }
}

type Attempt = {
  options: Parameters<typeof completeText>[0]
  overlap: string
  partial: (text: string) => Promise<void>
  report: WritingReport
}

async function stream({ options, overlap, partial, report }: Attempt) {
  const { completeText } = await import('../provider/completeText')
  const result = await completeText(options)
  if ('textStream' in result) {
    let last = 0
    let text = ''
    for await (const part of result.textStream) {
      text += part
      if (Date.now() - last < 160) continue
      const next = reconcileOverlap(text, overlap)
      if (!next.text.trim()) continue
      last = Date.now()
      await partial(next.text)
    }
  }
  const text = await result.text
  const reason = await result.finishReason
  record(report, await result.usage)
  if (reason !== 'length' && reason !== 'stop') error('Generation was interrupted', 502)
  return { ...reconcileOverlap(text, overlap, true), truncated: reason === 'length' }
}

export async function generate(ctx: ActionCtx, args: Generation): Promise<WritingResult> {
  validate(args)
  const { documentId, modelId, effort, key, revision } = args
  const subject = await getSubject(ctx)
  const { credentials, instructions, userId } = await ctx.runQuery(
    internal.documents._writingContext,
    { subject, documentId, modelId },
  )
  const plan = await ctx.runQuery(internal.documents._writingPlan, {
    documentId,
    userId,
    revision,
    from: args.from.uid,
    to: args.to.uid,
  })
  const prepared = await buildWritingPrompt(chunkReader(ctx, userId, plan), plan, args,
    credentials, instructions)
  const { overlap, report, sources, anchor } = prepared
  const access = { documentId, userId, sources }
  async function attempt(echo: string) {
    await ctx.runQuery(internal.documents._checkSources, access)
    const { systemPrompt, messages } = prepared.request(echo)
    return stream({
      options: {
        credentials,
        modelId,
        effort,
        system: systemPrompt,
        messages,
        maxOutputTokens: credentials.model?.outputTokens,
        cacheId: 'documents:' + documentId,
        stream: true,
      },
      overlap: echo,
      report,
      partial: async text => {
        await ctx.runMutation(internal.documents._partial, { ...access, key, text })
      },
    })
  }
  try {
    let result = await attempt(overlap)
    const retry = !!overlap && result.mismatch
    if (retry) result = await attempt('')
    await ctx.runQuery(internal.documents._checkSources, access)
    if (result.truncated && args.operation === 'reword') {
      error('The rewrite reached the model output limit. Try a shorter selection.', 413)
    }
    const text = args.operation === 'reword' ? result.text.trim() : result.text
    if (!text.trim() && !retry) error('The model returned no text', 502)
    return {
      text,
      anchor,
      report,
      truncated: result.truncated,
      correction: retry && (!text.trim() || needsCorrection(text, overlap)),
    }
  } catch (cause) {
    const { ConvexError } = await import('convex/values')
    if (cause instanceof ConvexError) throw cause
    error('Could not generate text with the selected model', 502)
  }
}
