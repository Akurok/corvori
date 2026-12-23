import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { allowedTarget } from './operations/access'
import { cancelOne } from './operations/records'
import { isAuthorized, retire } from './runtime'

/** Cancels affected operations in the same transaction that narrows target availability. */
export async function revokeRestrictedTargets(
  ctx: MutationCtx,
  ownerId: Id<'users'>,
  serverKey: string,
) {
  const runtimes = await ctx.db
    .query('mcpRuntimes')
    .withIndex('by_ownerId_serverKey', (q) =>
      q.eq('ownerId', ownerId).eq('serverKey', serverKey),
    )
    .collect()
  for (const runtime of runtimes) {
    await revokeRuntimeTargets(ctx, runtime, 'MCP target availability changed')
  }
}

/** Preserves live server state when the updated agent still has access. */
export async function reconcileAgentSelection(
  ctx: MutationCtx,
  agentId: Id<'agents'>,
) {
  const runtimes = await ctx.db
    .query('mcpRuntimes')
    .withIndex('by_agentId', (q) => q.eq('agentId', agentId))
    .collect()
  const reason = 'Agent tool selection changed'
  for (const runtime of runtimes) {
    if (runtime.state === 'disconnected') continue
    if (await isAuthorized(ctx, runtime)) {
      await revokeRuntimeTargets(ctx, runtime, reason)
    } else {
      await retire(ctx, runtime, reason)
    }
  }
}

async function revokeRuntimeTargets(
  ctx: MutationCtx,
  runtime: Doc<'mcpRuntimes'>,
  reason: string,
) {
  const operations = await ctx.db
    .query('mcpOperations')
    .withIndex('by_runtimeId_state',
      (q) => q.eq('runtimeId', runtime._id).eq('state', 'running'))
    .collect()
  for (const operation of operations) {
    if ((await allowedTarget(ctx, operation)) !== 'revoked') continue
    await cancelOne(ctx, operation, `${reason}. Execution revoked.`)
  }
}
