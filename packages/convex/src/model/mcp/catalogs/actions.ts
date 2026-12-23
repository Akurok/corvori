'use node'

import { api, internal } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { extractErrorMessage } from '@cv/convex/errors'
import type { McpCatalogAppendArgs, McpCatalogIdArgs, ToolkitCatalogQueueArgs } from '@cv/convex/validators/mcpCatalogs'
import type { StreamExecutionArgs } from '@cv/convex/validators/streams'
import type { McpRuntimeScope } from '@cv/core/types'
import { MAX_MCP_STDERR_CHARS } from '@cv/core/types/mcp'
import { MCP_DEFINITION_CONTENT_TYPE, type McpCatalogSnapshot, type McpDefinition, mcpDefinitionSchema } from '@cv/core/types/mcp-catalog'

import { sidecarUrl } from '../../sidecar'
import { sidecarRequest } from '../../sidecarTransport'

type ActiveRefresh = {
  scope: McpRuntimeScope
  bootId: string
  generation: string
  expiresAt: number
}

class CatalogProbeError extends Error {
  constructor(message: string, readonly startupStderr: string) {
    super(message)
  }
}

/** Bounds all refresh HTTP requests independently of the toolkit operation watcher. */
export async function catalogRequest<T>(
  route: string,
  body: unknown,
): Promise<T> {
  const response = await fetch(
    new URL(`/mcp-ext/catalog/${route}`, sidecarUrl()),
    sidecarRequest({
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(route === 'probe' ? 65_000 : 60_000),
    }),
  )

  const result = (await response.json()) as T & {
    error?: string
    startupStderr?: string
  }
  if (!response.ok || result.error) {
    const message = result.error ?? `MCP catalog HTTP ${response.status}`
    if (typeof result.startupStderr === 'string') {
      throw new CatalogProbeError(message, result.startupStderr)
    }
    throw new Error(message)
  }

  return result
}

/** Stages complete definitions, then changes the published pointer in one transaction. */
export async function refreshCatalog(
  ctx: ActionCtx,
  catalogId: Id<'mcpCatalogs'>,
  active?: ActiveRefresh,
) {
  let snapshot: McpCatalogSnapshot | undefined
  let secrets: string[] = []

  try {
    const connection = await ctx.runQuery(internal.mcpCatalogs._launch, {
      catalogId,
    })
    secrets = [
      connection.apiKey,
      ...Object.values(connection.secretEnv ?? {}),
    ].filter((value): value is string => !!value)

    snapshot = active
      ? await catalogRequest<McpCatalogSnapshot>('active', active)
      : await catalogRequest<McpCatalogSnapshot>('probe', connection)

    await copySnapshot(ctx, catalogId, snapshot)

    const publishedId = await ctx.runMutation(internal.mcpCatalogs._publish, {
      catalogId,
      count: snapshot.count,
      fingerprint: snapshot.fingerprint,
    })

    if (active && snapshot.changeToken !== undefined) {
      await catalogRequest('acknowledge', {
        ...active,
        expiresAt: Date.now() + 30_000,
        changeToken: snapshot.changeToken,
      }).catch(() => {})
    }

    return {
      catalogId: publishedId,
      count: snapshot.count,
      transport: snapshot.transport,
    }
  } catch (error) {
    const redact = (text: string) =>
      secrets.reduce(
        (value, secret) => value.replaceAll(secret, '[redacted]'),
        text,
      )
    const message = redact(extractErrorMessage(error))
    await ctx.runMutation(internal.mcpCatalogs._fail, {
      catalogId,
      error: message,
      startupStderr: error instanceof CatalogProbeError
        ? redact(error.startupStderr).slice(-MAX_MCP_STDERR_CHARS)
        : undefined,
    })
    // eslint-disable-next-line preserve-caught-error
    throw new Error(message)
  } finally {
    if (snapshot) {
      await catalogRequest('release', { id: snapshot.id }).catch(() => {})
    }
  }
}

async function copySnapshot(
  ctx: ActionCtx,
  catalogId: Id<'mcpCatalogs'>,
  snapshot: McpCatalogSnapshot,
) {
  let cursor: number | null = 0
  let count = 0

  while (cursor !== null) {
    const page: { tools: McpDefinition[]; nextCursor: number | null } =
      await catalogRequest('page', { id: snapshot.id, cursor })
    if (page.nextCursor !== null && page.nextCursor <= cursor) {
      throw new Error('Invalid MCP snapshot cursor')
    }

    const rows: McpCatalogAppendArgs['tools'] = []
    try {
      for (const raw of page.tools) {
        const definition = mcpDefinitionSchema.parse(raw)
        const blob = new Blob([JSON.stringify(definition)], {
          type: MCP_DEFINITION_CONTENT_TYPE,
        })
        const definitionRef = await ctx.storage.store(blob)

        rows.push({
          name: definition.name,
          description: definition.description?.slice(0, 256),
          descriptionTruncated: (definition.description?.length ?? 0) > 256,
          diagnostic: definition.diagnostic,
          definitionRef,
          order: count++,
          bytes: blob.size,
        })
      }

      await ctx.runMutation(internal.mcpCatalogs._append, {
        catalogId,
        tools: rows,
      })
    } catch (error) {
      // Published/staged rows own their references even if a mutation response was lost.
      const owned: string[] = await ctx.runQuery(
        internal.mcpCatalogs._references,
        { catalogId },
      )
      for (const row of rows) {
        if (!owned.includes(row.definitionRef)) {
          await ctx.storage.delete(row.definitionRef)
        }
      }
      throw error
    }
    cursor = page.nextCursor
  }
  if (count !== snapshot.count) {
    throw new Error('Incomplete MCP discovery snapshot')
  }
}

export async function expireCatalog(
  ctx: ActionCtx,
  args: McpCatalogIdArgs,
): Promise<void> {
  const more = await ctx.runMutation(internal.mcpCatalogs._expire, args)
  if (more) {
    await ctx.scheduler.runAfter(0, internal.actions.mcpCatalogs._expire, args)
  }
}

/** Runs one probe at a time for the newly linked toolkit. */
export async function probeToolkitQueue(
  ctx: ActionCtx,
  args: ToolkitCatalogQueueArgs,
) {
  const [serverId, ...remaining] = args.serverIds
  if (!serverId) return
  try {
    const catalogId = await ctx.runMutation(
      internal.mcpCatalogs._beginToolkitProbe,
      { serverId, toolkitRevision: args.toolkitRevision },
    )
    if (catalogId) await refreshCatalog(ctx, catalogId)
  } finally {
    if (remaining.length) {
      await ctx.scheduler.runAfter(
        0,
        internal.actions.mcpCatalogs._probeToolkitQueue,
        { ...args, serverIds: remaining },
      )
    }
  }
}

/** Starts settings discovery only after the existing saved configuration is accepted. */
export async function refreshSavedCatalog(
  ctx: ActionCtx,
  serverId: Id<'mcpServers'>,
) {
  const catalogId = await ctx.runMutation(api.mcpCatalogs.begin, { serverId })
  return refreshCatalog(ctx, catalogId)
}

type ActiveRuntimeSummary = {
  scope: McpRuntimeScope
  initialization?: string
  bootId?: string
  generation?: string
  serverId?: string
}

/** Reads notifications without touching a busy tool; actual refresh runs independently. */
export async function refreshStaleCatalogs(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  serverIds?: string[],
  preloadedRuntimes?: ActiveRuntimeSummary[],
) {
  const runtimes = preloadedRuntimes
    ?? (await ctx.runQuery(internal.mcpCatalogs._activeRuntimes, execution))
  const targets = runtimes.filter(
    (runtime): runtime is ActiveRuntimeSummary & { serverId: string } =>
      Boolean(runtime.serverId)
      && (!serverIds || serverIds.includes(runtime.serverId!)),
  )
  await Promise.all(
    targets.map((runtime) => probeRuntimeCatalogStatus(ctx, execution, runtime)),
  )
  return runtimes
}

async function probeRuntimeCatalogStatus(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
  runtime: ActiveRuntimeSummary & { serverId: string },
) {
  try {
    const response = await fetch(
      new URL('/mcp-ext/status', sidecarUrl()),
      sidecarRequest({
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ scope: runtime.scope }),
        signal: AbortSignal.timeout(2_000),
      }),
    )
    const status = (await response.json()) as { catalogStale?: boolean }
    if (response.ok && status?.catalogStale) {
      await ctx.runMutation(internal.mcpCatalogs._beginActive, {
        ...execution,
        serverId: runtime.serverId as Id<'mcpServers'>,
      })
    }
  } catch (error) {
    await ctx
      .runMutation(internal.mcpCatalogs._activeFailure, {
        ...execution,
        serverId: runtime.serverId as Id<'mcpServers'>,
        error: error instanceof Error
          ? error.message
          : 'MCP catalog refresh unavailable',
      })
      .catch(() => {})
  }
}

export async function refreshActiveCatalog(
  ctx: ActionCtx,
  args: McpCatalogIdArgs & { runtimeId: Id<'mcpRuntimes'>; key: string },
) {
  const runtime = await ctx.runQuery(internal.mcp._catalogRuntime, {
    runtimeId: args.runtimeId,
    key: args.key,
  })
  if (!runtime?.bootId || !runtime.generation) {
    await ctx.runMutation(internal.mcpCatalogs._fail, {
      catalogId: args.catalogId,
      error: 'MCP catalog runtime was revoked',
    })
    return
  }
  await refreshCatalog(ctx, args.catalogId, {
    scope: runtime.scope,
    bootId: runtime.bootId,
    generation: runtime.generation,
    expiresAt: Date.now() + 30_000,
  })
}
