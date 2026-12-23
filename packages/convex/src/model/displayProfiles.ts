import type { Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'

export type DisplayProfileKind = 'user' | 'agent'

type DisplayProfileInput = {
  kind: DisplayProfileKind
  targetId: string
  name?: string
  avatarId?: Id<'avatars'>
}

/** Reads cold display metadata for a user or agent without subscribing to hot rows. */
export function getDisplayProfile(
  ctx: QueryCtx | MutationCtx,
  kind: DisplayProfileKind,
  targetId: string,
) {
  return ctx.db
    .query('displayProfiles')
    .withIndex('by_target', (q) => q.eq('kind', kind).eq('targetId', targetId))
    .unique()
}

/** Inserts a cold display profile row for a newly created entity. */
export async function insertDisplayProfile(
  ctx: MutationCtx,
  { kind, targetId, name, avatarId }: DisplayProfileInput,
) {
  await ctx.db.insert('displayProfiles', { kind, targetId, name, avatarId })
}

/** Keeps the cold display profile row in sync with user settings or agent updates. */
export async function syncDisplayProfile(
  ctx: MutationCtx,
  { kind, targetId, name, avatarId }: DisplayProfileInput,
) {
  const existing = await getDisplayProfile(ctx, kind, targetId)
  if (existing) {
    if (existing.name === name && existing.avatarId === avatarId) return
    await ctx.db.patch(existing._id, { name, avatarId })
    return
  }
  await ctx.db.insert('displayProfiles', { kind, targetId, name, avatarId })
}

/** Removes a cold display profile row when its owner is deleted. */
export async function deleteDisplayProfile(
  ctx: MutationCtx,
  kind: DisplayProfileKind,
  targetId: string,
) {
  const existing = await getDisplayProfile(ctx, kind, targetId)
  if (existing) await ctx.db.delete(existing._id)
}
