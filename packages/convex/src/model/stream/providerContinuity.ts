'use node'

import type { ProviderTransportObserver } from '@cv/core/provider-continuity'
import { createHash } from 'node:crypto'

import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import type { ProviderContinuityScope } from '../../validators/providerRequests'
import type { StreamExecutionArgs } from '../../validators/streams'
import type { ProviderCredentials } from '../provider/providers'

type ContinuityOptions = {
  execution: StreamExecutionArgs
  messageId: Id<'messages'>
  credentials: ProviderCredentials
}

/** Observes one ChatGPT transport step to persist scoped routing continuity. */
export function createProviderContinuityObserver(
  ctx: ActionCtx,
  options: ContinuityOptions,
): ProviderTransportObserver {
  return async (body) => {
    const scope = continuityScope(body, options)
    const prepared = await ctx.runMutation(
      internal.streams._prepareProviderRequest,
      { ...options.execution, scope },
    )
    return {
      continuity: prepared.value,
      onResponse: async (metadata) => {
        const saved = await ctx.runMutation(
          internal.streams._saveProviderContinuity,
          {
            ...options.execution,
            scope,
            value: metadata.continuity,
            reset: metadata.continuityReset,
          },
        )
        if (!saved) throw new Error('Stream execution is no longer active')
      },
    }
  }
}

function continuityScope(
  body: Record<string, unknown>,
  { credentials, messageId }: ContinuityOptions,
): ProviderContinuityScope {
  const cacheKeyHash = createHash('sha256')
    .update(JSON.stringify(body.prompt_cache_key) ?? 'undefined')
    .digest('hex')
  return {
    providerId: credentials.providerId ?? '',
    ownerId: credentials.ownerId ?? '',
    connectionId: credentials.connectionId ?? '',
    model: String(body.model ?? ''),
    cacheKeyHash,
    messageId,
  }
}
