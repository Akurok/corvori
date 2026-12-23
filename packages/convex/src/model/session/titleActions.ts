'use node'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { getSubject } from '../../functions'
import type { _getTitleContext } from './title'
import { sanitizeTitle } from './title'

/** Regenerates a title without persisting it. */
export async function regenerateTitle(
  ctx: ActionCtx,
  args: { sessionId: Id<'sessions'> },
): Promise<string | undefined> {
  const subject = await getSubject(ctx)
  const resolved = await ctx.runQuery(
    internal.sessions._getRegenerateTitleContext,
    {
      sessionId: args.sessionId,
      subject,
    },
  )
  return composeTitle(resolved, args.sessionId)
}

/** Generates and persists a title for the given session. */
export async function generateTitle(
  ctx: ActionCtx,
  args: { sessionId: Id<'sessions'>; assistantText?: string },
): Promise<string | undefined> {
  const resolved = await ctx.runQuery(internal.sessions._getTitleContext, args)
  const title = await composeTitle(resolved, args.sessionId)
  if (title) {
    await ctx.runMutation(internal.sessions._patchTitle, {
      sessionId: args.sessionId,
      title,
    })
  }
  return title
}

async function composeTitle(
  resolved: Awaited<ReturnType<typeof _getTitleContext>>,
  sessionId: Id<'sessions'>,
): Promise<string | undefined> {
  if (!resolved) return
  const fallback = resolved.fallback || undefined
  if (!resolved.modelId || !resolved.exchange) return fallback
  if (!resolved.credentials?.providerId) {
    console.warn(
      `composeTitle: no provider configured for titleModel "${resolved.modelId}", using fallback title`,
    )
    return fallback
  }

  try {
    const { completeText } = await import('../provider/completeText')
    const result = await completeText({
      modelId: resolved.modelId,
      effort: 'none',
      sendReasoning: false,
      credentials: resolved.credentials,
      cacheId: `title:${sessionId}`,
      system: resolved.systemPrompt,
      prompt: resolved.exchange,
      maxOutputTokens: 512,
    })

    const cleaned = sanitizeTitle(await result.text)
    if (cleaned) return cleaned

    console.warn(
      `composeTitle: model "${resolved.modelId}" returned empty text (finishReason: ${result.finishReason}), using fallback title`,
    )
  } catch (err) {
    // Fall back to the truncated first message on any provider/config failure
    console.error(
      `composeTitle: provider call failed for model "${resolved.modelId}", using fallback title`,
      err,
    )
  }

  return fallback
}
