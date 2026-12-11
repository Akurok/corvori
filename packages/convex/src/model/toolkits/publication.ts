import {
  MAX_TOOLKITS,
  normalizeToolkitName,
  validateToolkitManifest,
} from '@cv/core/types/toolkit'
import type { ToolkitManifest } from '@cv/core/types/toolkit'

import { internal } from '../../_generated/api'
import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { ToolkitPublishArgs } from '../../validators/toolkits'
import { toolkitActor } from './access'
import { assertConfigurationCapacity } from './capacity'
import { componentRows, publishComponents } from './components'

/** Publishes a validated snapshot and replaces affected runtime configurations. */
export async function publish(ctx: MutationCtx, args: ToolkitPublishArgs) {
  const actor = await toolkitActor(ctx, args.subject)
  const manifest = validateToolkitManifest(JSON.parse(args.manifest))

  const row = args.toolkitId
    ? await ctx.db.get(args.toolkitId)
    : await ctx.db
        .query('toolkits')
        .withIndex('by_ownerId_root', (q) =>
          q.eq('ownerId', actor._id).eq('root', args.root),
        )
        .unique()
  assertPublicationTarget(row, args, actor._id)

  const name = manifest.name ?? row?.name ?? args.root.split('/').at(-1)!
  await assertUniqueName(ctx, actor._id, name, row?._id)
  const revisionChanged = row?.revision !== args.revision
  const id = await saveToolkit(ctx, row, args, actor._id, { ...manifest, name })
  if (!row || revisionChanged) await publishComponents(ctx, id, args)
  await assertConfigurationCapacity(ctx, actor._id)
  if (!row && args.connections.length) {
    const servers = await componentRows(ctx, id)
    await ctx.scheduler.runAfter(
      0,
      internal.actions.mcpCatalogs._probeToolkitQueue,
      { serverIds: servers.map((server) => server._id), toolkitRevision: args.revision },
    )
  }

  return id
}

async function assertUniqueName(
  ctx: MutationCtx,
  ownerId: Id<'users'>,
  name: string,
  toolkitId?: Id<'toolkits'>,
) {
  const normalized = normalizeToolkitName(name)
  if (!normalized) error('Set a non-blank toolkit name in .agents/toolkit.json')

  const rows = await ctx.db
    .query('toolkits')
    .withIndex('by_ownerId', (q) => q.eq('ownerId', ownerId))
    .take(MAX_TOOLKITS + 1)
  const conflict = rows.some(
    (row) =>
      row._id !== toolkitId && normalizeToolkitName(row.name) === normalized,
  )
  if (conflict) {
    const displayName = JSON.stringify(name)
    error(
      `A toolkit named ${displayName} is already linked. ` +
        'Choose a unique name in .agents/toolkit.json.',
      409,
    )
  }
}

function assertPublicationTarget(
  row: Doc<'toolkits'> | null,
  args: ToolkitPublishArgs,
  ownerId: Id<'users'>,
) {
  if (args.toolkitId && !row) error('Toolkit was removed during refresh', 409)

  const refreshSuperseded =
    args.previousRevision !== undefined &&
    row?.revision !== args.previousRevision
  if (refreshSuperseded) {
    error('Toolkit revision changed during refresh', 409)
  }

  if (row && row.ownerId !== ownerId) {
    error('Toolkit not found', 404)
  }
  if (row && row.root !== args.root) {
    error('Linked root changed', 409)
  }
}

async function saveToolkit(
  ctx: MutationCtx,
  row: Doc<'toolkits'> | null,
  args: ToolkitPublishArgs,
  ownerId: Id<'users'>,
  manifest: ToolkitManifest & { name: string },
) {
  const fields = {
    root: args.root,
    name: manifest.name,
    version: manifest.version,
    revision: args.revision,
    manifest: args.manifest,
    status: 'ready' as const,
    diagnostic: undefined,
  }
  if (row) {
    await ctx.db.patch(row._id, fields)
    return row._id
  }
  return ctx.db.insert('toolkits', {
    ...fields,
    ownerId,
    root: args.root,
    skillsEnabled: true,
    disabledSkills: [],
  })
}
