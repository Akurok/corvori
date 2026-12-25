import { comparePosition } from '@cv/core/utils/folder-tree'
import type { QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import type { ChunkArgs, PlanArgs, ReferenceArgs } from '../../validators/documents'
import { ancestry, members, owner, type Page, type PageId, requirePage, type UserId } from './access'
import { head, locate } from './content'

async function settings(ctx: QueryCtx, id: PageId) {
  return ctx.db.query('documentWritingSettings').withIndex('page',
    q => q.eq('documentId', id)).unique()
}

/** References follow the same audience rule as inherited writing instructions. */
async function visible(ctx: QueryCtx, id: PageId, audience: Set<UserId>) {
  if (!await ctx.db.get(id)) return false
  const trail = await ancestry(ctx, id)
  if (trail.some(row => row.archived)) return false
  const allowed = await members(ctx, trail)
  return [...audience].every(user => allowed.has(user))
}

export async function assertSources(
  ctx: QueryCtx,
  id: PageId,
  user: UserId,
  sources: PageId[] = [],
) {
  await requirePage(ctx, id, user)
  if (!await sourcesVisible(ctx, id, sources)) error('Writing context changed', 409)
}

export async function sourcesVisible(ctx: QueryCtx, id: PageId, sources: PageId[] = []) {
  if (!sources.length) return true
  const audience = await members(ctx, await ancestry(ctx, id))
  for (const source of sources) {
    if (!await visible(ctx, source, audience)) return false
  }
  return true
}

export async function saveReferences(ctx: AuthMutationCtx, args: ReferenceArgs) {
  const { documentId, pins } = args
  await owner(ctx, documentId)
  if (pins.includes(documentId) || pins.length !== new Set(pins).size) {
    error('Choose distinct reference pages', 400)
  }
  await assertSources(ctx, documentId, ctx.userId, pins)
  const prior = await settings(ctx, documentId)
  if (prior) return ctx.db.replace(prior._id, args)
  await ctx.db.insert('documentWritingSettings', args)
}

async function resolvePins(ctx: QueryCtx, trail: Page[], audience: Set<UserId>) {
  let previous: boolean | undefined
  let inherit = true
  const chosen = new Set<PageId>()
  const local = await settings(ctx, trail[0]._id)
  for (const row of trail) {
    if (row !== trail[0] && !await visible(ctx, row._id, audience)) break
    const config = row === trail[0] ? local : await settings(ctx, row._id)
    previous ??= config?.previous
    if (inherit && config) {
      for (const pin of config.pins) chosen.add(pin)
      inherit = config.inherit
    }
  }
  chosen.delete(trail[0]._id)
  const pins: PageId[] = []
  for (const id of chosen) if (await visible(ctx, id, audience)) pins.push(id)
  return {
    pins,
    unavailable: pins.length !== chosen.size,
    previous: previous ?? false,
    local: {
      pins: (local?.pins ?? []).filter(id => pins.includes(id)),
      inherit: local?.inherit ?? true,
      previous: local?.previous,
    },
  }
}

export async function writingPreferences(ctx: QueryCtx, page: Page) {
  const trail = await ancestry(ctx, page._id)
  return resolvePins(ctx, trail, await members(ctx, trail))
}

async function siblings(
  ctx: QueryCtx,
  page: Page,
  audience: Set<UserId>,
  pins: PageId[],
) {
  if (!page.parentId || !await visible(ctx, page.parentId, audience)) return []
  const rows = await ctx.db.query('documents').withIndex('children',
    q => q.eq('parentId', page.parentId)).collect()
  const result: PageId[] = []
  for (const row of rows.sort(comparePosition)) {
    if (row._id === page._id) break
    if (!pins.includes(row._id) && await visible(ctx, row._id, audience)) {
      result.push(row._id)
    }
  }
  return result
}

async function describe(ctx: QueryCtx, id: PageId) {
  const page = await ctx.db.get(id)
  const current = await head(ctx, id)
  return {
    id,
    title: page!.title,
    revision: current.revision,
    chunks: current.chunks.map(chunk => chunk.indexId),
  }
}

export async function writingPlan(ctx: QueryCtx, args: PlanArgs) {
  const page = await requirePage(ctx, args.documentId, args.userId)
  const trail = await ancestry(ctx, page._id)
  const audience = await members(ctx, trail)
  const prefs = await resolvePins(ctx, trail, audience)
  const preceding = prefs.previous ? await siblings(ctx, page, audience, prefs.pins) : []
  const current = await head(ctx, page._id)
  if (current.revision !== args.revision) error('Page changed. Try again.', 409)
  const start = await locate(ctx, current, args.from)
  const end = args.from === args.to ? start : await locate(ctx, current, args.to)
  if (start === null || end === null || end < start) error('Passage unavailable', 409)
  return {
    start,
    end,
    page: await describe(ctx, page._id),
    references: await Promise.all(prefs.pins.map(id => describe(ctx, id))),
    chapters: await Promise.all(preceding.map(id => describe(ctx, id))),
    unavailable: prefs.unavailable,
    parent: page.parentId,
  }
}
export type WritingPlan = Awaited<ReturnType<typeof writingPlan>>

/** Return one bounded fragment, even when a block spans multiple storage records. */
export async function writingChunk(ctx: QueryCtx, args: ChunkArgs) {
  const { documentId, userId, source, index, revision, part } = args
  await assertSources(ctx, documentId, userId, source === documentId ? [] : [source])
  const current = await head(ctx, source)
  const chunk = current.chunks[index]
  if (!chunk || current.revision !== revision) error('Page changed. Try again.', 409)
  const row = await ctx.db.get(chunk.parts[part])
  if (!row) error('Page unavailable', 409)
  return { body: row.body, more: part + 1 < chunk.parts.length }
}
