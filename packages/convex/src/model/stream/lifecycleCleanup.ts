import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import type { TrackStreamOutputArgs } from '../../validators/streams'
import { allVersionParts } from '../messageContents'
import { cancelScheduledExecution, ownsExecution } from './execution'
import { expireStream } from './expiry'
import { discardStream } from './lifecycleTerminal'
import { collectToolOutputStorageIds } from './toolOutput'

export const ORPHAN_OUTPUT_TTL_MS = 24 * 60 * 60 * 1000
export const ORPHAN_OUTPUT_PRUNE_BATCH_SIZE = 100

export async function _trackOffloadedOutput(
  ctx: MutationCtx,
  { streamId, generation, messageId, storageId }: TrackStreamOutputArgs,
) {
  const stream = await ctx.db.get(streamId)
  if (!ownsExecution(stream, { streamId, generation })) {
    await ctx.storage.delete(storageId)
    return false
  }
  await ctx.db.insert('offloadedOutputs', { streamId, messageId, storageId })
  return true
}

/** Deletes tool output blobs that didn't make it into the final message. */
export async function cleanUpOffloadedOutputs(
  ctx: MutationCtx,
  streamId: Id<'streams'>,
) {
  const rows = await ctx.db
    .query('offloadedOutputs')
    .withIndex('by_streamId', (q) => q.eq('streamId', streamId))
    .collect()
  if (rows.length === 0) return

  const validByMessage = new Map<Id<'messages'>, Set<Id<'_storage'>>>()
  for (const row of rows) {
    if (validByMessage.has(row.messageId)) continue
    validByMessage.set(
      row.messageId,
      new Set(
        collectToolOutputStorageIds(await allVersionParts(ctx, row.messageId)),
      ),
    )
  }

  for (const row of rows) {
    if (!validByMessage.get(row.messageId)?.has(row.storageId)) {
      await ctx.storage.delete(row.storageId).catch(() => {})
    }
    await ctx.db.delete(row._id)
  }
}

export type PruneOrphanedOutputsArgs = {
  cursor?: string | null
  cutoff?: number
}

/** Paginates stale offloaded output rows and reclaims blobs no longer referenced by any version. */
export async function pruneOrphanedOutputs(
  ctx: MutationCtx,
  args: PruneOrphanedOutputsArgs = {},
) {
  const cutoff = args.cutoff ?? Date.now() - ORPHAN_OUTPUT_TTL_MS
  const page = await ctx.db
    .query('offloadedOutputs')
    .withIndex('by_creation_time', (q) => q.lt('_creationTime', cutoff))
    .paginate({
      cursor: args.cursor ?? null,
      numItems: ORPHAN_OUTPUT_PRUNE_BATCH_SIZE,
    })

  const streamActive = new Map<Id<'streams'>, boolean>()
  const validByMessage = new Map<Id<'messages'>, Set<Id<'_storage'>>>()

  for (const row of page.page) {
    if (row._creationTime >= cutoff) continue

    // Leave rows for streams that are still running
    let active = streamActive.get(row.streamId)
    if (active === undefined) {
      active = (await ctx.db.get(row.streamId)) !== null
      streamActive.set(row.streamId, active)
    }
    if (active) continue

    let valid = validByMessage.get(row.messageId)
    if (!valid) {
      valid = new Set(
        collectToolOutputStorageIds(await allVersionParts(ctx, row.messageId)),
      )
      validByMessage.set(row.messageId, valid)
    }
    if (!valid.has(row.storageId)) {
      await ctx.storage.delete(row.storageId).catch(() => {})
    }
    await ctx.db.delete(row._id)
  }

  if (!page.isDone) {
    await ctx.scheduler.runAfter(0, internal.streams.pruneOrphanedOutputs, {
      cursor: page.continueCursor,
      cutoff,
    })
  }
}

export async function _prune(ctx: MutationCtx) {
  const streams = await ctx.db
    .query('streams')
    .withIndex('by_leaseExpiresAt', (q) => q.lt('leaseExpiresAt', Date.now()))
    .collect()

  for (const stream of streams) {
    await expireStream(ctx, stream)
  }
}

export async function remove(ctx: MutationCtx, streamId: Id<'streams'>) {
  const stream = await ctx.db.get(streamId)
  if (!stream) return
  await cancelScheduledExecution(ctx, stream)
  await discardStream(ctx, streamId)
}
