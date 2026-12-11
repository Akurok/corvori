'use node'

import type { RewordContext } from '@cv/core/reword'

import { internal } from '../../_generated/api'
import type { ActionCtx } from '../../_generated/server'
import type { RewordHistoryArgs } from '../../validators/reword'
import { estimateTokens, headTokens, tailTokens } from '../context'
import type { readReword, readRewordHistory } from './reads'

type ContextRange = {
  bounds: Omit<RewordHistoryArgs, 'cursor'>
  summary?: string
}

type References = Pick<Awaited<ReturnType<typeof readReword>>, 'earlier' | 'later'>

/** Shares the available input between both directions, reusing any unused space. */
export async function surroundingContext(
  ctx: ActionCtx,
  references: References,
  context: RewordContext,
  available: number,
) {
  const before = context.before === 'full' ? available : context.before
  const after = context.after === 'full' ? available : context.after
  const beforeBudget = Math.min(before,
    Math.max(Math.floor(available / 2), available - after))
  let earlier = await readContext(ctx, references.earlier, beforeBudget)
  const afterBudget = Math.min(after, available - earlier.tokens)
  const later = await readContext(ctx, references.later, afterBudget)
  const remaining = Math.min(before, available - later.tokens)
  if (earlier.limited && remaining > beforeBudget) {
    earlier = await readContext(ctx, references.earlier, remaining)
  }
  return { earlier: earlier.text, later: later.text }
}

type ContextPage = Awaited<ReturnType<typeof readRewordHistory>>

async function* contextEntries(ctx: ActionCtx, { bounds, summary }: ContextRange) {
  let cursor: string | null = null
  do {
    const batch: ContextPage = await ctx.runQuery(internal.chat._readRewordHistory, {
      ...bounds,
      cursor,
    })
    yield* batch.page
    cursor = batch.isDone ? null : batch.cursor
  } while (cursor)
  if (summary) yield summary
}

async function readContext(
  ctx: ActionCtx,
  range: ContextRange | undefined,
  budget: number,
) {
  if (!range) return { text: '', tokens: 0, limited: false }
  const backwards = range.bounds.order === 'desc'
  const clip = backwards ? tailTokens : headTokens
  const entries: string[] = []
  let remaining = budget
  if (budget > 0) {
    for await (const entry of contextEntries(ctx, range)) {
      const tokens = await estimateTokens(entry)
      entries.push(tokens <= remaining ? entry : await clip(entry, remaining))
      remaining -= tokens
      if (remaining <= 0) break
    }
  }
  if (backwards) entries.reverse()
  const text = await clip(entries.join(''), budget)
  return { text, tokens: await estimateTokens(text), limited: remaining <= 0 }
}
