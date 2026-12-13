'use node'
import { internal } from '../../_generated/api'
import type { Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import type { IndexMemoryArgs } from '../../validators/memories'
import type { ProgressArgs, WorkArgs } from '../../validators/memoryModels'
import { postSidecar } from '../sidecar'

async function indexOne(ctx: ActionCtx, id: Id<'memoryVectors'>, operation?: string) {
  const item = await ctx.runQuery(internal.memories._get, { id, operation })
  if (!item) return false
  const embedding = await postSidecar<number[]>('/embeddings', {
    ...item,
    kind: 'passage',
    background: !!operation,
  }, AbortSignal.timeout(25000))
  return ctx.runMutation(internal.memories._installVector, { id, operation, embedding })
}

/** Active-index updates run independently of the low-priority rebuild. */
export async function indexMemory(ctx: ActionCtx, { id }: IndexMemoryArgs) {
  await indexOne(ctx, id)
}

export async function work(ctx: ActionCtx, { id, step, ids }: WorkArgs) {
  const op = await ctx.runQuery(internal.memories._operation, { id, step })
  if (!op) return
  const result: ProgressArgs = { id, step }
  let processed = 0
  try {
    if (op.phase === 'install') {
      const status = await postSidecar<Omit<ProgressArgs, 'id' | 'step'>>(
        '/embeddings/install',
        {
          id,
          model: op.target.model,
          revision: op.target.modelRevision,
          download: op.download,
        },
        AbortSignal.timeout(8000),
      )
      Object.assign(result, status)
    } else {
      for (const row of ids) {
        if (await indexOne(ctx, row, id)) processed++
      }
    }
  } catch {
    result.error =
      'The local embedding service did not respond. Check the sidecar and retry.'
    result.transient = true
  }
  await ctx.runMutation(internal.memories._progress, { ...result, processed })
}
