import type { Doc, Id } from '../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../_generated/server'
import type { AuthMutationCtx, AuthQueryCtx } from '../functions'
import type { SettingsKey, SettingsPatch } from '../validators/settings'
import * as Avatars from './avatars'
import { assertCustomCssCap, assertShellPathCap, assertWebSearchInstancesCap } from './caps'
import { DEFAULT_SETTINGS, type ResolvedSettings } from './defaults'
import { syncDisplayProfile } from './displayProfiles'

export async function getOrDefault(
  ctx: AuthQueryCtx,
): Promise<ResolvedSettings> {
  const doc = await get(ctx)

  if (!doc) {
    return { ...DEFAULT_SETTINGS } as ResolvedSettings
  }

  const { _id: _id, _creationTime: _ct, ownerId: _oid, ...rest } = doc
  return { ...DEFAULT_SETTINGS, ...rest } as ResolvedSettings
}

export async function get(ctx: AuthQueryCtx | AuthMutationCtx) {
  return await getByOwnerId(ctx, ctx.userId)
}

export async function getByOwnerId(
  ctx: QueryCtx | MutationCtx,
  ownerId: Id<'users'>,
) {
  const settings = await ctx.db
    .query('settings')
    .withIndex('by_ownerId', (q) => q.eq('ownerId', ownerId))
    .unique()

  // Pre-release settings saves stored the old built-in palette as an override.
  if (settings?.theme?.source.toLowerCase() === '#8a771d') {
    return { ...settings, theme: undefined }
  }
  return settings
}

export async function update(
  ctx: AuthMutationCtx,
  { patch: { theme, ...patch } }: { patch: SettingsPatch },
) {
  assertCustomCssCap(patch.customCss)
  assertShellPathCap(patch.shell)
  assertWebSearchInstancesCap(patch.webSearchInstances)

  const existing = await get(ctx)
  const changes = theme === undefined ? patch : { ...patch, theme: theme ?? undefined }

  if (existing) {
    await ctx.db.patch(existing._id, changes)
  } else {
    await ctx.db.insert('settings', { ownerId: ctx.userId, ...changes })
  }

  if ('displayName' in patch) {
    await syncDisplayProfile(ctx, {
      kind: 'user',
      targetId: ctx.userId,
      name: patch.displayName,
      avatarId: existing?.avatarId,
    })
  }
}

export async function ensureForUser(
  ctx: MutationCtx,
  ownerId: Id<'users'>,
  patch: Partial<Doc<'settings'>>,
) {
  const existing = await getByOwnerId(ctx, ownerId)
  const id = existing
    ? (await ctx.db.patch(existing._id, patch), existing._id)
    : await ctx.db.insert('settings', { ownerId, ...patch })

  if ('displayName' in patch || 'avatarId' in patch) {
    await syncDisplayProfile(ctx, {
      kind: 'user',
      targetId: ownerId,
      name: 'displayName' in patch ? patch.displayName : existing?.displayName,
      avatarId: 'avatarId' in patch ? patch.avatarId : existing?.avatarId,
    })
  }
  return id
}

export async function remove(
  ctx: AuthMutationCtx,
  { key }: { key: SettingsKey },
) {
  const existing = await ctx.db
    .query('settings')
    .withIndex('by_ownerId', (q) => q.eq('ownerId', ctx.userId))
    .unique()

  if (existing) {
    await ctx.db.patch(existing._id, { [key]: undefined })
    if (key === 'displayName') {
      await syncDisplayProfile(ctx, {
        kind: 'user',
        targetId: ctx.userId,
        name: undefined,
        avatarId: existing.avatarId,
      })
    }
  }
}

export async function clearAvatar(ctx: AuthMutationCtx) {
  const existing = await get(ctx)
  if (!existing?.avatarId) return

  const previousAvatarId = existing.avatarId
  await ctx.db.patch(existing._id, { avatarId: undefined })
  await syncDisplayProfile(ctx, {
    kind: 'user',
    targetId: ctx.userId,
    name: existing.displayName,
    avatarId: undefined,
  })
  await Avatars.removeIfUnreferenced(ctx, previousAvatarId)
}

export async function confirmAvatarUpload(
  ctx: AuthMutationCtx,
  {
    originalStorageId,
    thumbStorageId,
  }: {
    originalStorageId: Id<'_storage'>
    thumbStorageId: Id<'_storage'>
  },
) {
  const avatarId = await Avatars._create(ctx, {
    storageId: originalStorageId,
    thumbStorageId,
  })

  const existing = await get(ctx)
  if (existing) {
    const previousAvatarId = existing.avatarId
    await ctx.db.patch(existing._id, { avatarId })
    await syncDisplayProfile(ctx, {
      kind: 'user',
      targetId: ctx.userId,
      name: existing.displayName,
      avatarId,
    })
    if (previousAvatarId) {
      await Avatars.removeIfUnreferenced(ctx, previousAvatarId)
    }
  } else {
    await ctx.db.insert('settings', {
      ownerId: ctx.userId,
      avatarId,
    })
    await syncDisplayProfile(ctx, {
      kind: 'user',
      targetId: ctx.userId,
      name: undefined,
      avatarId,
    })
  }

  return avatarId
}
