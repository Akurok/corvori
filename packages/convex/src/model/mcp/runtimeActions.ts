'use node'

import type { McpRuntimeStatus } from '@cv/core/types'
import type { PaginationResult } from 'convex/server'

import { internal } from '../../_generated/api'
import type { Doc } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import type { McpCleanupArgs } from '../../validators/mcp'
import { getSidecar, postSidecar } from '../sidecar'
import { runtimeScope, UNSTARTED_RETENTION_MS } from './runtime'

type Runtime = Doc<'mcpRuntimes'>
type Snapshot = { bootId: string; runtimes: McpRuntimeStatus[] }
type Reconciliation = {
  capturedAt: number
  bootId: string
  remaining: Map<string, McpRuntimeStatus>
}

const DISCONNECT_TIMEOUT_MS = 10_000

/** Retries journaled revocation independently of the settings request. */
export async function cleanup(ctx: ActionCtx, args: McpCleanupArgs) {
  const row = await ctx.runQuery(internal.mcp._cleanup, args)
  if (!row) return
  await postSidecar(
    '/mcp-ext/disconnect',
    { scope: row.scope },
    AbortSignal.timeout(DISCONNECT_TIMEOUT_MS),
  )
  await ctx.runMutation(internal.mcp._cleanupDone, args)
}

/** Reconciles live processes with durable ownership and current configuration. */
export async function reconcile(ctx: ActionCtx): Promise<void> {
  await ctx.runMutation(internal.mcp._pruneInactiveRuntimes, {})
  await retryCleanups(ctx)
  const capturedAt = Date.now()
  const snapshot = await getSidecar<Snapshot>('/mcp-ext/runtimes')

  const reconciliation: Reconciliation = {
    capturedAt,
    bootId: snapshot.bootId,
    remaining: new Map(
      snapshot.runtimes.map((status) => [status.scope.key, status]),
    ),
  }

  await Promise.all(
    ['connecting', 'connected', 'closing', 'closed'].map((state) =>
      reconcileState(ctx, state, reconciliation)
    ),
  )
  await Promise.all(
    [...reconciliation.remaining.values()].map((status) =>
      postSidecar(
        '/mcp-ext/disconnect',
        { scope: status.scope },
        AbortSignal.timeout(DISCONNECT_TIMEOUT_MS),
      )
    ),
  )
}

async function retryCleanups(ctx: ActionCtx) {
  const pending = await ctx.runQuery(internal.mcp._pendingCleanups, {})
  if (pending.length === 0) return
  await Promise.all(
    pending.map(async (row) => {
      try {
        await ctx.runAction(internal.actions.mcp._cleanup, {
          cleanupId: row._id,
        })
      } catch {
        /* The next reconciliation retries teardown. */
      }
    }),
  )
}

async function reconcileState(
  ctx: ActionCtx,
  state: string,
  reconciliation: Reconciliation,
) {
  let cursor: string | null = null
  do {
    const page: PaginationResult<Runtime> = await ctx.runQuery(
      internal.mcp._runtimePage,
      { state, paginationOpts: { cursor, numItems: 64 } },
    )
    if (page.page.length > 0) {
      const authorized = await ctx.runQuery(internal.mcp._inspectRuntimes, {
        scopes: page.page.map((row) => runtimeScope(row)),
      })
      await Promise.all(
        page.page.map((row) =>
          reconcileRuntime(ctx, row, reconciliation, Boolean(authorized[row.key]))
        ),
      )
    }
    cursor = page.isDone ? null : page.continueCursor
  } while (cursor)
}

async function reconcileRuntime(
  ctx: ActionCtx,
  row: Runtime,
  reconciliation: Reconciliation,
  allowed: boolean,
) {
  const status = reconciliation.remaining.get(row.key)
  reconciliation.remaining.delete(row.key)

  if (!allowed) {
    await ctx.runMutation(internal.mcp._retireRuntime, {
      runtimeId: row._id,
      key: row.key,
      reason: 'MCP access or configuration changed',
    })
    return
  }
  if (!status && row.updatedAt > reconciliation.capturedAt) return
  if (!status && row.state === 'connecting' && !row.bootId) {
    if (row.updatedAt <= reconciliation.capturedAt - UNSTARTED_RETENTION_MS) {
      await ctx.runMutation(internal.mcp._pruneUnstartedRuntime, {
        runtimeId: row._id,
        key: row.key,
      })
    }
    return
  }

  await recordSnapshotStatus(ctx, row, status, reconciliation.bootId)
}

async function recordSnapshotStatus(
  ctx: ActionCtx,
  row: Runtime,
  status: McpRuntimeStatus | undefined,
  bootId: string,
) {
  const replaced = row.bootId && row.bootId !== bootId
  const live = status?.state === 'connected' || status?.state === 'connecting'
  if (live && !replaced) return

  const reason = replaced || !status
    ? 'MCP connection lost. The previous server state is unavailable.'
    : (status.reason ?? 'MCP connection lost.')
  await ctx.runMutation(internal.mcp._updateRuntimeStatus, {
    runtimeId: row._id,
    key: row.key,
    state: 'lost',
    expectedUpdatedAt: row.updatedAt,
    reason,
  })
}
