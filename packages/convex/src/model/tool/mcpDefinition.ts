import { type McpDefinition, mcpDefinitionSchema } from '@cv/core/types/mcp-catalog'

import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { ActionCtx } from '../../_generated/server'
import { ToolError } from '../../errors'
import type { StreamExecutionArgs } from '../../validators/streams'

type DefinitionTarget = Pick<
  Doc<'mcpCatalogTools'>,
  'catalogId' | 'definitionRef' | 'bytes'
>

type CacheEntry = { value: Promise<McpDefinition>; bytes: number }

export type McpDefinitionBlobCache = Map<string, CacheEntry>

export type McpDefinitionLoadOptions = {
  /** Storage IDs already authorized in the current step. */
  authorized?: Set<string>
  /** Action-scoped cache for immutable storage blobs (never caches authorization). */
  blobCache?: McpDefinitionBlobCache
}

const MAX_CACHE_ENTRIES = 16
const MAX_CACHE_BYTES = 8 * 1024 * 1024

/** Creates a bounded per-action cache for immutable MCP definition blobs. */
export function createMcpDefinitionCache(): McpDefinitionBlobCache {
  return new Map<string, CacheEntry>()
}

/** Reuses immutable catalog blobs within an execution, without caching authorization. */
export function createMcpDefinitionReader(
  ctx: ActionCtx,
  execution: StreamExecutionArgs,
) {
  const cache = createMcpDefinitionCache()
  return async (target: DefinitionTarget) => {
    await authorizeDefinition(ctx, target.definitionRef, execution)
    const key = `${target.catalogId}:${target.definitionRef}`
    const cached = cache.get(key)
    if (cached) return cached.value

    const value = readDefinition(ctx, target.definitionRef)
    rememberDefinition(cache, key, { value, bytes: target.bytes })
    return value
  }
}

function rememberDefinition(
  cache: Map<string, CacheEntry>,
  key: string,
  entry: CacheEntry,
) {
  if (entry.bytes > MAX_CACHE_BYTES) return
  let bytes = [...cache.values()].reduce((sum, row) => sum + row.bytes, 0)

  while (cache.size) {
    const entryLimitReached = cache.size >= MAX_CACHE_ENTRIES
    const byteLimitReached = bytes + entry.bytes > MAX_CACHE_BYTES
    if (!entryLimitReached && !byteLimitReached) break
    const oldest = cache.entries().next().value!
    bytes -= oldest[1].bytes
    cache.delete(oldest[0])
  }
  cache.set(key, entry)
  void entry.value.catch(() => {
    if (cache.get(key) === entry) cache.delete(key)
  })
}

/** Reads a complete definition only after its owning catalog target was authorized. */
export async function loadMcpDefinition(
  ctx: ActionCtx,
  reference: string,
  execution: StreamExecutionArgs,
  options?: McpDefinitionLoadOptions,
) {
  const authorized = options?.authorized
  if (!authorized?.has(reference)) {
    await authorizeDefinition(ctx, reference, execution)
    authorized?.add(reference)
  }

  const blobCache = options?.blobCache
  if (!blobCache) return readDefinition(ctx, reference)

  const cached = blobCache.get(reference)
  if (cached) {
    blobCache.delete(reference)
    blobCache.set(reference, cached)
    return cached.value
  }

  let bytes = 0
  const value = readDefinitionWithSize(ctx, reference).then((result) => {
    bytes = result.bytes
    return result.definition
  })
  const entry: CacheEntry = { value, bytes: 0 }
  rememberDefinition(blobCache, reference, entry)
  const definition = await value
  if (blobCache.get(reference) === entry) {
    entry.bytes = bytes
    if (bytes > MAX_CACHE_BYTES) {
      blobCache.delete(reference)
    } else {
      trimDefinitionCache(blobCache)
    }
  }
  return definition
}

function trimDefinitionCache(cache: McpDefinitionBlobCache) {
  let bytes = [...cache.values()].reduce((sum, row) => sum + row.bytes, 0)
  while (cache.size > 1 && bytes > MAX_CACHE_BYTES) {
    const oldest = cache.entries().next().value!
    bytes -= oldest[1].bytes
    cache.delete(oldest[0])
  }
}

async function authorizeDefinition(
  ctx: ActionCtx,
  reference: string,
  execution: StreamExecutionArgs,
) {
  await ctx.runQuery(internal.mcpCatalogs._definitionAccess, {
    ...execution,
    definitionRef: reference as Id<'_storage'>,
  })
}

async function readDefinition(ctx: ActionCtx, reference: string) {
  const { definition } = await readDefinitionWithSize(ctx, reference)
  return definition
}

async function readDefinitionWithSize(ctx: ActionCtx, reference: string) {
  const blob = await ctx.storage.get(reference as Id<'_storage'>)
  if (!blob) {
    throw new ToolError('MCP definition unavailable; refresh this catalog')
  }
  const text = await blob.text()
  return {
    definition: mcpDefinitionSchema.parse(JSON.parse(text)),
    bytes: blob.size || text.length,
  }
}
