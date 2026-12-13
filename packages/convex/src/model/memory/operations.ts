import { memoryModels, type ModelId, modelIds } from '@cv/core/memory-model'
import { internal } from '../../_generated/api'
import type { Doc } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { type AuthMutationCtx, type AuthQueryCtx, requireRole } from '../../functions'
import { minRole } from '../../lib/roles'
import type { MemoryIndex, Operation, OperationKey, ProgressArgs, RetryArgs, StartModelArgs } from '../../validators/memoryModels'
import { active, enqueue, settings } from './vectors'

type State = Doc<'memorySettings'>

export async function modelStatus(ctx: AuthQueryCtx) {
  const state = await settings(ctx)
  const admin = minRole(ctx.role, 'admin')
  const op = state?.operation
  const failure = state?.failure
  return {
    active: active(state) ?? null,
    selected: state?.selected?.model,
    installed: modelIds.filter(id =>
      state?.installed.includes(memoryModels[id].revision)
    ),
    operation: op
      && {
        id: op.id,
        model: op.target.model,
        phase: op.phase,
        bytes: op.bytes,
        processed: admin ? op.processed : undefined,
      },
    failed: !!failure,
    failure: admin ? failure : undefined,
  }
}

export async function countMemories(ctx: AuthQueryCtx) {
  requireRole(ctx.role, 'admin')
  const rows = await ctx.db.query('agentMemories').take(201)
  return rows.length > 200 ? null : rows.length
}

function targetIndex(state: State | null, model: ModelId, id: string) {
  const modelRevision = memoryModels[model].revision
  if (state?.selected?.modelRevision === modelRevision) return state.selected
  return { model, modelRevision, generation: id }
}

export async function startModel(
  ctx: AuthMutationCtx,
  { model, download }: StartModelArgs,
) {
  requireRole(ctx.role, 'admin')
  const state = await settings(ctx)
  if (state?.operation) error('A model operation is already in progress.', 409)
  if (active(state)?.model === model) error('Model already enabled.', 409)

  const id = crypto.randomUUID()
  const target = targetIndex(state, model, id)
  const installed = state?.installed ?? []
  if (!download && !installed.includes(target.modelRevision)) {
    error('Confirm the download first.', 409)
  }

  const operation: Operation = {
    id,
    target,
    download,
    phase: 'install',
    step: 0,
    attempts: 0,
    bytes: 0,
    processed: 0,
    scanned: false,
  }

  if (state) await ctx.db.patch(state._id, { operation, failure: undefined })
  else await ctx.db.insert('memorySettings', { operation, enabled: false, installed })
  await schedule(ctx, operation)
}

export async function retryModel(ctx: AuthMutationCtx, { id, download }: RetryArgs) {
  requireRole(ctx.role, 'admin')
  const state = await settings(ctx)
  const failure = state?.failure
  if (!failure || failure.id !== id) error('Operation has changed.', 409)
  await startModel(ctx, { model: failure.model, download })
}

async function retire(ctx: MutationCtx, index: MemoryIndex, id?: string, keep = false) {
  await ctx.scheduler.runAfter(0, internal.actions.memories._stop, {
    id,
    model: index.model,
  })
  if (!keep) {
    await ctx.scheduler.runAfter(0, internal.memories._cleanGeneration, {
      generation: index.generation,
    })
  }
}

async function discard(ctx: MutationCtx, state: State) {
  const op = state.operation
  if (op) {
    await retire(ctx, op.target, op.id,
      state.selected?.generation === op.target.generation)
  }
}

export async function cancelModel(ctx: AuthMutationCtx, { id }: { id: string }) {
  requireRole(ctx.role, 'admin')
  const state = await settings(ctx)
  if (!state || state.operation?.id !== id) return
  await discard(ctx, state)
  await ctx.db.patch(state._id, { operation: undefined })
}

export async function disableModel(ctx: AuthMutationCtx) {
  requireRole(ctx.role, 'admin')
  const state = await settings(ctx)
  if (!state) return
  await discard(ctx, state)
  const index = active(state)
  if (index) await retire(ctx, index, undefined, true)
  await ctx.db.patch(state._id, {
    enabled: false,
    operation: undefined,
    failure: undefined,
  })
}

async function schedule(ctx: MutationCtx, { id, step }: Operation, delay = 0) {
  await ctx.scheduler.runAfter(delay, internal.memories._step, { id, step })
}

async function scan(ctx: MutationCtx, op: Operation) {
  const page = await ctx.db.query('agentMemories').paginate({
    cursor: op.cursor ?? null,
    numItems: 32,
  })
  for (const row of page.page) {
    if (await enqueue(ctx, row, op.target)) op.processed++
  }
  op.scanned = page.isDone
  op.cursor = page.continueCursor
}

async function activate(ctx: MutationCtx, state: State, op: Operation) {
  const old = state.selected
  if (old && old.generation !== op.target.generation) await retire(ctx, old)
  await ctx.db.patch(state._id, {
    selected: op.target,
    enabled: true,
    operation: undefined,
  })
}

function matches(op: Operation | undefined, key: OperationKey): op is Operation {
  return op?.id === key.id && op.step === key.step
}

function pendingBatch(ctx: QueryCtx, index: MemoryIndex) {
  return ctx.db.query('memoryVectors').withIndex('by_generation',
    q => q.eq('generation', index.generation).eq('pending', true)).take(4)
}

/** Read the pending range and activate in the same transaction as the final check. */
export async function step(ctx: MutationCtx, key: OperationKey) {
  const state = await settings(ctx)
  if (!state || !matches(state.operation, key)) return
  const op = { ...state.operation, step: key.step + 1 }
  if (op.phase === 'index' && !op.scanned) {
    await scan(ctx, op)
    await ctx.db.patch(state._id, { operation: op })
    return schedule(ctx, op)
  }
  const rows = op.phase === 'index' ? await pendingBatch(ctx, op.target) : []
  if (op.phase === 'index' && !rows.length) return activate(ctx, state, op)
  await ctx.db.patch(state._id, { operation: op })
  await ctx.scheduler.runAfter(0, internal.actions.memories._work, {
    id: op.id,
    step: op.step,
    ids: rows.map(row => row._id),
  })
  // Scheduled actions may be interrupted. Only a still-current step can restart.
  await schedule(ctx, op, 120_000)
}

export async function currentOperation(ctx: QueryCtx, key: OperationKey) {
  const op = (await settings(ctx))?.operation
  return matches(op, key) ? op : null
}

async function fail(ctx: MutationCtx, state: State, op: Operation, args: ProgressArgs) {
  await discard(ctx, state)
  const installed = state.installed.filter(rev =>
    !args.missing || rev !== op.target.modelRevision
  )
  const failure = {
    id: op.id,
    model: op.target.model,
    message: args.error!,
    download: !installed.includes(op.target.modelRevision),
  }
  await ctx.db.patch(state._id, { operation: undefined, installed, failure })
}

export async function progress(ctx: MutationCtx, args: ProgressArgs) {
  const state = await settings(ctx)
  if (!state || !matches(state.operation, args)) return

  const op = { ...state.operation, step: args.step + 1 }
  op.attempts = args.transient ? op.attempts + 1 : 0
  if (args.error && (!args.transient || op.attempts > 5)) {
    return fail(ctx, state, op, args)
  }

  let installed = state.installed
  if (args.ready) {
    installed = [...new Set([...installed, op.target.modelRevision])]
    op.phase = 'index'
    await ctx.scheduler.runAfter(0, internal.actions.memories._stop, { id: op.id })
  }
  op.bytes = args.bytes ?? op.bytes
  op.processed += args.processed ?? 0
  await ctx.db.patch(state._id, { operation: op, installed })
  const delay = op.phase === 'install' ? 750 : 0
  await schedule(ctx, op, op.attempts ? 1000 * 2 ** op.attempts : delay)
}
