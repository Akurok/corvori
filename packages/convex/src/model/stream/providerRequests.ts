import type { ProviderContinuity } from '@cv/core/provider-continuity'
import { isRoutingHeader } from '@cv/core/provider-continuity'

import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { ProviderContinuityScope } from '../../validators/providerRequests'
import type { PrepareProviderRequestArgs, ResolveProviderCacheIdArgs, SaveProviderContinuityArgs, StreamExecutionArgs } from '../../validators/streams'
import { getState, patchState } from '../session/state'
import { ownsExecution } from './execution'

/** Keeps the original route assigned to the prefix warmed before an agent switch. */
export async function resolveProviderCacheId(
  ctx: MutationCtx,
  args: ResolveProviderCacheIdArgs,
) {
  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) {
    error('Stream execution is no longer active', 409)
  }

  const { sessionId, agentId } = stream
  const { prefixDigest } = args
  const baseline = (await getState(ctx, sessionId))?.cacheId
  if (baseline?.switchedAgents) {
    return baseline.prefixDigest === prefixDigest ? sessionId : prefixDigest
  }

  if (baseline && baseline.agentId !== agentId) {
    await patchState(ctx, sessionId, {
      cacheId: { ...baseline, switchedAgents: true },
    })
    return baseline.prefixDigest === prefixDigest ? sessionId : prefixDigest
  }

  if (baseline?.prefixDigest !== prefixDigest) {
    await patchState(ctx, sessionId, {
      cacheId: { agentId, prefixDigest, switchedAgents: false },
    })
  }
  return sessionId
}

/** Describes the identity change without retaining raw cache keys. */
export function continuityResetReason(
  previous: ProviderContinuityScope | undefined,
  next: ProviderContinuityScope,
) {
  if (!previous || previous.messageId !== next.messageId) return 'new-turn'
  if (previous.providerId !== next.providerId) return 'provider-changed'
  const connectionChanged = previous.ownerId !== next.ownerId
    || previous.connectionId !== next.connectionId
  if (connectionChanged) return 'connection-changed'
  if (previous.model !== next.model) return 'model-changed'
  if (previous.cacheKeyHash !== next.cacheKeyHash) return 'cache-key-changed'
  return 'none'
}

/** Resolves state under execution ownership, independent of action generation changes. */
export async function prepareProviderRequest(
  ctx: MutationCtx,
  args: PrepareProviderRequestArgs,
) {
  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) {
    error('Stream execution is no longer active', 409)
  }
  if (stream.state.processingMessageId !== args.scope.messageId) {
    error('Stream turn changed', 409)
  }

  const resetReason = continuityResetReason(
    stream.providerContinuity?.scope,
    args.scope,
  )
  const value = resetReason === 'none' ? stream.providerContinuity?.value : undefined
  if (resetReason !== 'none') {
    await ctx.db.patch(stream._id, {
      providerContinuity: { scope: args.scope },
    })
  }

  return { value, resetReason }
}

/** Keeps the first issued value, replacing it only when sign-in ownership changes. */
export async function saveProviderContinuity(
  ctx: MutationCtx,
  args: SaveProviderContinuityArgs,
) {
  const stream = await ctx.db.get(args.streamId)

  if (!ownsExecution(stream, args)) return false
  if (stream.state.processingMessageId !== args.scope.messageId) return false

  const reason = continuityResetReason(
    stream.providerContinuity?.scope,
    args.scope,
  )
  if (reason !== 'none') return false

  assertContinuity(args.value)
  const existing = stream.providerContinuity?.value
  const authChanged = args.value && existing?.authRevision !== args.value.authRevision
  const replace = args.reset || authChanged || !existing
  if (replace) {
    await ctx.db.patch(stream._id, {
      providerContinuity: { scope: args.scope, value: args.value },
    })
  }

  return true
}

function assertContinuity(value: ProviderContinuity | undefined) {
  if (!value) return
  if (!isRoutingHeader(value.token) || !isRoutingHeader(value.authRevision)) {
    error('Invalid provider continuity state', 400)
  }
}

export async function clearProviderContinuity(
  ctx: MutationCtx,
  args: StreamExecutionArgs,
) {
  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) return
  if (stream.providerContinuity) {
    await ctx.db.patch(stream._id, { providerContinuity: undefined })
  }
}
