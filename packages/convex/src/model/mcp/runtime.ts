import type { McpRuntimeScope } from '@cv/core/types'
import { MAX_MCP_STDERR_CHARS } from '@cv/core/types'

import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { minRole } from '../../lib/roles'
import type { McpRuntimeConnectedArgs, McpRuntimePageArgs, McpRuntimeRetireArgs, McpRuntimeStatusArgs, McpRuntimeUnstartedArgs } from '../../validators/mcp'
import { getSessionWithWorkspace, workspaceKey } from '../session/folderContext'
import { getMembership } from '../session/memberships'
import { interruptForRuntime } from './operations/records'
import { resolveByKey } from './servers'
import { isMcpServerSelected } from './toolPolicy'

type Runtime = Doc<'mcpRuntimes'>

type Selector = {
  ownerId?: Id<'users'>
  sessionId?: Id<'sessions'>
  agentId?: Id<'agents'>
  serverKey?: string
}

export function runtimeScope(row: Runtime): McpRuntimeScope {
  return {
    epoch: row.epoch ?? 0,
    key: row.key,
    ownerId: row.ownerId,
    sessionId: row.sessionId,
    agentId: row.agentId,
    serverId: row.serverKey,
    revision: row.revision,
  }
}

/** Journals teardown in the same transaction that revokes configuration. */
export async function retire(ctx: MutationCtx, row: Runtime, reason: string) {
  const operationState = row.state === 'lost' ? 'lost' : 'cancelled'
  await interruptForRuntime(ctx, row._id, reason, operationState)
  await ctx.db.patch(row._id, {
    state: 'disconnected',
    reason,
    updatedAt: Date.now(),
  })
  await scheduleCleanup(ctx, row)
}

async function scheduleCleanup(ctx: MutationCtx, row: Runtime) {
  const cleanupId = await ctx.db.insert('mcpCleanups', {
    scope: runtimeScope(row),
  })
  await ctx.scheduler.runAfter(0, internal.actions.mcp._cleanup, { cleanupId })
}

export async function revoke(
  ctx: MutationCtx,
  selector: Selector,
  reason: string,
) {
  const rows = await rowsForSelector(ctx, selector)
  for (const row of rows) {
    if (selector.serverKey && row.serverKey !== selector.serverKey) continue
    if (row.state !== 'disconnected') await retire(ctx, row, reason)
  }
}

function rowsForSelector(ctx: QueryCtx, selector: Selector) {
  if (selector.sessionId) {
    return ctx.db
      .query('mcpRuntimes')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', selector.sessionId!))
      .collect()
  }
  if (selector.agentId) {
    return ctx.db
      .query('mcpRuntimes')
      .withIndex('by_agentId', (q) => q.eq('agentId', selector.agentId!))
      .collect()
  }
  return ctx.db
    .query('mcpRuntimes')
    .withIndex('by_ownerId', (q) => q.eq('ownerId', selector.ownerId!))
    .collect()
}

type RuntimeInput = {
  ownerId: Id<'users'>
  sessionId: Id<'sessions'>
  agentId: Id<'agents'>
  invokedBy: Id<'users'>
  serverKey: string
  revision: number
}

/** Creates a session-local identity before any process is launched. */
export async function authorizeRuntime(ctx: MutationCtx, input: RuntimeInput) {
  const session = await getSessionWithWorkspace(ctx, input.sessionId)
  if (!session) error('Workspace is unavailable or changing', 409)
  const workspaceUnavailable = session.contextLock || session.settings?.disabled
  if (workspaceUnavailable) {
    error('Workspace is unavailable or changing', 409)
  }
  if (!(await hasInvocationAccess(ctx, input.sessionId, input.invokedBy))) {
    error('Session access revoked', 403)
  }

  const row = await ensureRuntime(ctx, input, workspaceKey(session.workspace))
  const refreshLease = row.state === 'connecting' || row.invokedBy !== input.invokedBy
  if (refreshLease) {
    await ctx.db.patch(row._id, {
      invokedBy: input.invokedBy,
      updatedAt: Date.now(),
    })
  }

  return {
    runtimeId: row._id,
    scope: runtimeScope(row),
    bootId: row.bootId,
    generation: row.generation,
    recoveryReason: row.state === 'connecting' ? row.reason : undefined,
    expiresAt: Date.now() + 30_000,
  }
}

async function ensureRuntime(
  ctx: MutationCtx,
  input: RuntimeInput,
  authority: string,
): Promise<Runtime> {
  const row = await ctx.db
    .query('mcpRuntimes')
    .withIndex('by_sessionId_agentId_serverKey', (q) =>
      q
        .eq('sessionId', input.sessionId)
        .eq('agentId', input.agentId)
        .eq('serverKey', input.serverKey))
    .unique()

  const sameConfiguration = row?.revision === String(input.revision)
    && row.workspaceKey === authority
  if (row && sameConfiguration && !isInactive(row)) {
    return row
  }

  const fields = runtimeFields(input, authority, row)
  if (row) {
    if (row.state !== 'disconnected') {
      const reason = row.reason ?? 'MCP configuration or workspace changed'
      await retire(ctx, row, reason)
    }
    await ctx.db.replace(row._id, fields)
    return (await ctx.db.get(row._id))!
  }

  const id = await ctx.db.insert('mcpRuntimes', fields)
  // The transaction publishes the database identity and epoch together
  await ctx.db.patch(id, { key: `${id}:${fields.epoch}` })
  return (await ctx.db.get(id))!
}

function runtimeFields(
  input: RuntimeInput,
  authority: string,
  row: Runtime | null,
) {
  // A new row must supersede any sidecar fence left by a pruned row.
  const epoch = Math.max(Date.now(), (row?.epoch ?? 0) + 1)
  const recoveryReason = row?.state === 'lost' && row.bootId
    ? row.reason ?? 'The MCP connection was lost.'
    : undefined
  return {
    ...input,
    revision: String(input.revision),
    workspaceKey: authority,
    epoch,
    key: row ? `${row._id}:${epoch}` : '',
    state: 'connecting',
    reason: recoveryReason,
    updatedAt: Date.now(),
  }
}

export async function connected(
  ctx: MutationCtx,
  args: McpRuntimeConnectedArgs,
) {
  const row = await ctx.db.get(args.runtimeId)
  if (!matchesCurrentRuntime(row, args.key) || row.state === 'lost') return false
  if (!(await isAuthorized(ctx, row))) return false
  const initialization = args.initialization ?? row.initialization
  const connectionRecorded = row.state === 'connected'
    && row.bootId === args.bootId
    && row.generation === args.generation
    && row.initialization === initialization
  if (connectionRecorded) return true

  await ctx.db.patch(row._id, {
    state: 'connected',
    bootId: args.bootId,
    generation: args.generation,
    initialization,
    reason: undefined,
    startupStderr: undefined,
    updatedAt: Date.now(),
  })

  return true
}

/** Rechecks current access for periodic reconciliation, independently of a turn. */
export async function isAuthorized(
  ctx: QueryCtx,
  row: Runtime,
): Promise<boolean> {
  const [agent, invoker, session] = await Promise.all([
    ctx.db.get(row.agentId),
    ctx.db.get(row.invokedBy),
    getSessionWithWorkspace(ctx, row.sessionId),
  ])
  if (!agent || !invoker || !session) return false

  const sessionUnavailable = session.settings?.disabled || session.contextLock
  if (sessionUnavailable) return false
  if (agent.ownerId !== row.ownerId) return false
  if (workspaceKey(session.workspace) !== row.workspaceKey) return false
  if (!(await hasInvocationAccess(ctx, row.sessionId, row.invokedBy))) return false // prettier-ignore

  const server = await resolveByKey(ctx, row.ownerId, row.serverKey, {
    agent,
    sessionId: row.sessionId,
  })
  if (!server || !server.enabled) return false
  if (String(server.revision ?? 0) !== row.revision) return false
  if (server.transport === 'stdio' && !minRole(invoker.role, 'admin')) return false // prettier-ignore

  return isMcpServerSelected(agent, server)
}

export async function inspect(ctx: QueryCtx, scope: McpRuntimeScope) {
  const sessionId = ctx.db.normalizeId('sessions', scope.sessionId)
  const agentId = ctx.db.normalizeId('agents', scope.agentId)
  if (!sessionId || !agentId) return null

  const row = await ctx.db
    .query('mcpRuntimes')
    .withIndex('by_sessionId_agentId_serverKey', (q) =>
      q
        .eq('sessionId', sessionId)
        .eq('agentId', agentId)
        .eq('serverKey', scope.serverId))
    .unique()

  if (!matchesCurrentRuntime(row, scope.key)) return null
  if (!(await isAuthorized(ctx, row))) return null
  return row
}

/** Batch-inspects a page of runtime scopes in a single query. */
export async function inspectBatch(ctx: QueryCtx, scopes: McpRuntimeScope[]) {
  const results = await Promise.all(
    scopes.map(async (scope) => [scope.key, Boolean(await inspect(ctx, scope))] as const),
  )
  return Object.fromEntries(results) as Record<string, boolean>
}

export async function catalogRuntime(
  ctx: QueryCtx,
  args: { runtimeId: Id<'mcpRuntimes'>; key: string },
) {
  const runtime = await ctx.db.get(args.runtimeId)
  if (!runtime || runtime.key !== args.key || runtime.state !== 'connected') {
    return null
  }
  if (!(await isAuthorized(ctx, runtime))) return null
  return {
    scope: runtimeScope(runtime),
    bootId: runtime.bootId,
    generation: runtime.generation,
  }
}

/** Applies status only while the authorized runtime identity is still current. */
export async function updateStatus(
  ctx: MutationCtx,
  args: McpRuntimeStatusArgs,
) {
  const row = await ctx.db.get(args.runtimeId)
  if (!matchesCurrentRuntime(row, args.key)) return
  const staleSnapshot = args.expectedUpdatedAt !== undefined
    && row.updatedAt !== args.expectedUpdatedAt
  if (staleSnapshot) return
  const startupStderr = args.startupStderr?.slice(-MAX_MCP_STDERR_CHARS)
    ?? row.startupStderr
  const unchanged = row.state === args.state
    && row.reason === args.reason
    && row.startupStderr === startupStderr
  if (unchanged) return
  if (args.state === 'lost') {
    const reason = args.reason ?? 'MCP connection lost.'
    await interruptForRuntime(ctx, row._id, reason, 'lost')
  }

  await ctx.db.patch(row._id, {
    state: args.state,
    reason: args.reason,
    startupStderr,
    updatedAt: Date.now(),
  })
}

export async function retireCurrent(
  ctx: MutationCtx,
  args: McpRuntimeRetireArgs,
) {
  const row = await ctx.db.get(args.runtimeId)
  if (!matchesCurrentRuntime(row, args.key)) return
  if (await isAuthorized(ctx, row)) return
  await retire(ctx, row, args.reason)
}

export function page(
  ctx: QueryCtx,
  { state, paginationOpts }: McpRuntimePageArgs,
) {
  return ctx.db
    .query('mcpRuntimes')
    .withIndex('by_state_updatedAt', (q) => q.eq('state', state))
    .paginate(paginationOpts)
}

const INACTIVE_RETENTION_MS = 24 * 60 * 60_000
export const UNSTARTED_RETENTION_MS = 5 * 60_000

function isInactive(row: Runtime) {
  return row.state === 'lost' || row.state === 'disconnected'
}

/** Prunes diagnostics and superseded scopes in bounded batches. */
export async function pruneInactive(ctx: MutationCtx) {
  const cutoff = Date.now() - INACTIVE_RETENTION_MS
  for (const state of ['lost', 'disconnected']) {
    const rows = await ctx.db
      .query('mcpRuntimes')
      .withIndex('by_state_updatedAt',
        (q) => q.eq('state', state).lt('updatedAt', cutoff))
      .take(64)
    for (const row of rows) await removeRuntime(ctx, row)
  }
}

export async function pruneUnstarted(
  ctx: MutationCtx,
  args: McpRuntimeUnstartedArgs,
) {
  const row = await ctx.db.get(args.runtimeId)
  if (!matchesCurrentRuntime(row, args.key) || row.state !== 'connecting') return
  if (row.bootId || row.updatedAt > Date.now() - UNSTARTED_RETENTION_MS) return
  await removeRuntime(ctx, row)
}

async function removeRuntime(ctx: MutationCtx, row: Runtime) {
  if (row.state !== 'disconnected') {
    const reason = row.reason ?? 'MCP connection expired.'
    await interruptForRuntime(ctx, row._id, reason, 'lost')
    await scheduleCleanup(ctx, row)
  }
  await ctx.db.delete(row._id)
}

/** Fences late acknowledgements and teardown requests against replacement runtimes. */
function matchesCurrentRuntime(
  row: Runtime | null,
  key: string,
): row is Runtime {
  if (!row) return false
  if (row.key !== key) return false
  return row.state !== 'disconnected'
}

/** Child sessions inherit membership checks, but never their parent's runtime identity. */
export async function hasInvocationAccess(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
  userId: Id<'users'>,
) {
  let session = await ctx.db.get(sessionId)
  const seen = new Set<string>()
  while (session?.parent) {
    if (seen.has(session._id)) return false
    seen.add(session._id)
    session = await ctx.db.get(session.parent.sessionId)
  }
  return !!session && !!(await getMembership(ctx, session._id, userId))
}
