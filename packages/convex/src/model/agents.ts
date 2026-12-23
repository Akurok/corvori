import type { Prompt } from '@cv/core/types/prompts'

import { internal } from '../_generated/api'
import type { Doc, Id } from '../_generated/dataModel'
import { error } from '../errors'
import type { AuthMutationCtx, AuthQueryCtx } from '../functions'
import { minRole } from '../lib/roles'
import type { CreateAgentArgs, UpdateAgentArgs } from '../validators/agents'
import { validateModelOverride } from './agent/modelOverride'
import { sanitizeSubAgents } from './agent/subagents'
import * as Avatars from './avatars'
import { assertCustomCssCap, assertShellPathCap, normalizeAgentPaths } from './caps'
import { createDefaultAgent, DEFAULT_CONTEXT_OPTIONS } from './defaults'
import { deleteDisplayProfile, insertDisplayProfile, syncDisplayProfile } from './displayProfiles'
import { reconcileAgentSelection } from './mcp/policyRevocation'
import { revoke as revokeMcp } from './mcp/runtime'
import * as Prompts from './prompts'
import * as Reminders from './reminders'
import { removeCacheRow } from './session/cache'
import { announcePresence } from './session/presence'
import { getByOwnerId } from './settings'
import { assertAgentIdle } from './skills/access'
import { start as startFileOperation } from './skills/operations'
import { prepareHomeRemoval } from './skills/removal'
import { stopForSession } from './stream/lifecycle'
import { refreshAgentName } from './tasks/definitions'
import { saveItemCategory } from './userCategories'

/** What the agent pickers and lists render. */
export type AgentSummary = Pick<
  Doc<'agents'>,
  '_id' | 'name' | 'description' | 'avatarId' | 'modelOverride'
>

/** All agents the user owns, as subsets of the docs for cheap read. */
export async function list(ctx: AuthQueryCtx): Promise<AgentSummary[]> {
  const agents = await ctx.db
    .query('agents')
    .withIndex('by_ownerId_name', (q) => q.eq('ownerId', ctx.userId))
    .order('asc')
    .collect()

  return agents.map(({ _id, name, description, avatarId, modelOverride }) => ({
    _id,
    name,
    description,
    avatarId,
    modelOverride,
  }))
}

export async function get(
  ctx: AuthQueryCtx,
  { agentId }: { agentId: Id<'agents'> },
) {
  const agent = await ctx.db.get(agentId)
  return agent?.ownerId === ctx.userId ? agent : null
}

/**
 * An agent flattened back into the shape the archive format expects, with its
 * prompt and reminder rows inlined alongside the owner's prompt library.
 */
export async function exportData(
  ctx: AuthQueryCtx,
  { agentId }: { agentId: Id<'agents'> },
) {
  const agent = await get(ctx, { agentId })
  if (!agent) return null

  const {
    _id,
    _creationTime,
    ownerId,
    avatarId,
    lastSelectedAt: _lastSelectedAt,
    ...rest
  } = agent

  const [prompts, reminders, library] = await Promise.all([
    Prompts.listForAgent(ctx, agentId, 'own'),
    Reminders.listForAgent(ctx, agentId),
    Prompts.listOwned(ctx, ownerId, 'library'),
  ])

  return {
    name: agent.name,
    avatarId,
    data: {
      ...rest,
      prompts: Prompts.toItems(prompts),
      reminderPrompts: Reminders.toItems(reminders),
    } as Record<string, unknown>,
    libraryPrompts: Prompts.toItems(library) as Prompt[],
  }
}

export async function create(ctx: AuthMutationCtx, args: CreateAgentArgs) {
  const {
    prompts,
    reminderPrompts,
    compactionPrompts,
    impersonationPrompts,
    categoryEdit,
    ...rest
  } = args
  assertCustomCssCap(rest.customCss)
  assertShellPathCap(rest.shell)

  if (rest.autoApprove?.paths) {
    rest.autoApprove = {
      ...rest.autoApprove,
      paths: normalizeAgentPaths(rest.autoApprove.paths),
    }
  }

  const agentId = await ctx.db.insert('agents', {
    ownerId: ctx.userId,
    ...DEFAULT_CONTEXT_OPTIONS,
    ...rest,
    modelOverride: rest.modelOverride
      ? await validateModelOverride(ctx, ctx.userId, rest.modelOverride)
      : undefined,
    subAgents: await sanitizeSubAgents(ctx, ctx.userId, args.subAgents),
  })
  await insertDisplayProfile(ctx, {
    kind: 'agent',
    targetId: agentId,
    name: rest.name,
    avatarId: undefined,
  })

  await Prompts.seed(ctx, {
    ownerId: ctx.userId,
    agentId,
    scope: 'own',
    items: prompts ?? createDefaultAgent().prompts,
  })
  if (reminderPrompts?.length) {
    await Reminders.seed(ctx, {
      ownerId: ctx.userId,
      agentId,
      scope: 'own',
      items: reminderPrompts,
    })
  }

  for (
    const [scope, items] of [
      ['compaction', compactionPrompts],
      ['impersonation', impersonationPrompts],
    ] as const
  ) {
    if (items?.length) {
      await Prompts.seed(ctx, { ownerId: ctx.userId, agentId, scope, items })
    }
  }

  if (categoryEdit) {
    await saveItemCategory(ctx, { kind: 'agent', ref: agentId }, categoryEdit)
  }
  return agentId
}

export async function update(
  ctx: AuthMutationCtx,
  { agentId, unset, categoryEdit, ...patch }: UpdateAgentArgs,
) {
  const agent = await requireOwned(ctx, agentId)

  if (
    patch.modelOverride
    && patch.modelOverride.modelId !== agent.modelOverride?.modelId
  ) {
    patch.modelOverride = await validateModelOverride(
      ctx,
      ctx.userId,
      patch.modelOverride,
    )
  }

  assertCustomCssCap(patch.customCss)
  assertShellPathCap(patch.shell)

  if (patch.autoApprove?.paths) {
    patch.autoApprove = {
      ...patch.autoApprove,
      paths: normalizeAgentPaths(patch.autoApprove.paths),
    }
  }
  if (patch.subAgents) {
    patch.subAgents = await sanitizeSubAgents(ctx, ctx.userId, patch.subAgents)
  }
  // Explicit `undefined` in a patch deletes the field. Used to clear overrides.
  const cleared = Object.fromEntries(
    (unset ?? []).map((key) => [key, undefined]),
  )
  await ctx.db.patch(agentId, { ...patch, ...cleared })
  if (patch.tools || unset?.includes('tools')) {
    await reconcileAgentSelection(ctx, agentId)
  }
  if (patch.name && patch.name !== agent.name) {
    await refreshAgentName(ctx, agentId, patch.name)
    await syncDisplayProfile(ctx, {
      kind: 'agent',
      targetId: agentId,
      name: patch.name,
      avatarId: agent.avatarId,
    })
  }
  if (categoryEdit) {
    await saveItemCategory(ctx, { kind: 'agent', ref: agentId }, categoryEdit)
  }
}

export async function remove(
  ctx: AuthMutationCtx,
  { agentId, removeFolder }: { agentId: Id<'agents'>; removeFolder?: boolean },
) {
  const agent = await requireOwned(ctx, agentId)
  const home = agent.homeId ? await ctx.db.get(agent.homeId) : null
  if (agent.fileOperationId || home?.operationId) {
    error('Wait for the personal folder operation to finish', 409)
  }

  const cleanupOperationId = await prepareHomeRemoval(ctx, agent, removeFolder)
  const settings = await getByOwnerId(ctx, agent.ownerId)
  if (settings?.recentAgentId === agentId) {
    await ctx.db.patch(settings._id, { recentAgentId: undefined })
  }

  const links = await ctx.db
    .query('sessionAgents')
    .withIndex('by_agentId', (q) => q.eq('agentId', agentId))
    .collect()

  for (const link of links) {
    await stopForSession(ctx, link.sessionId)
    const session = await ctx.db.get(link.sessionId)
    if (session?.activeAgentId === agentId) {
      await ctx.db.patch(session._id, {
        activeAgentId: undefined,
      })
    }
    await ctx.db.delete(link._id)
    await announcePresence(ctx, {
      sessionId: link.sessionId,
      participant: { type: 'agent', id: agentId },
      event: 'left',
    })
  }

  await ctx.scheduler.runAfter(0, internal.memories._clean, { agentId })
  await Prompts.removeForAgent(ctx, agentId)
  await Reminders.removeForAgent(ctx, agentId)
  await removeSessionCache(ctx, agentId)

  await revokeMcp(ctx, { agentId }, 'Agent deleted')
  await deleteDisplayProfile(ctx, 'agent', agentId)
  await ctx.db.delete(agentId)
  if (agent.avatarId) await Avatars.removeIfUnreferenced(ctx, agent.avatarId)
  return { cleanupOperationId }
}

async function removeSessionCache(ctx: AuthMutationCtx, agentId: Id<'agents'>) {
  const rows = await ctx.db
    .query('sessionCache')
    .withIndex('by_agentId', (q) => q.eq('agentId', agentId))
    .collect()

  for (const row of rows) await removeCacheRow(ctx, row)
}

export async function duplicate(
  ctx: AuthMutationCtx,
  { agentId }: { agentId: Id<'agents'> },
) {
  const agent = await requireOwned(ctx, agentId)

  if (minRole(ctx.role, 'admin')) {
    await assertAgentIdle(ctx, agentId, ctx.userId)
  }

  const {
    _id,
    _creationTime,
    avatarId: _avatarId,
    homeId: _homeId,
    fileOperationId: _fileOperationId,
    lastSelectedAt: _lastSelectedAt,
    ...copy
  } = agent

  const duplicateName = `${copy.name} (copy)`
  const duplicateId = await ctx.db.insert('agents', {
    ...copy,
    name: duplicateName,
  })
  await insertDisplayProfile(ctx, {
    kind: 'agent',
    targetId: duplicateId,
    name: duplicateName,
    avatarId: undefined,
  })
  await Prompts.copyForAgent(ctx, agentId, duplicateId, ctx.userId)
  await Reminders.copyForAgent(ctx, agentId, duplicateId, ctx.userId)

  if (minRole(ctx.role, 'admin') && agent.homeId) {
    await startFileOperation(ctx, { kind: 'duplicate', agentId, duplicateId })
  }

  return duplicateId
}

export async function clearAvatar(
  ctx: AuthMutationCtx,
  { agentId }: { agentId: Id<'agents'> },
) {
  const agent = await requireOwned(ctx, agentId)
  await ctx.db.patch(agentId, { avatarId: undefined })
  await syncDisplayProfile(ctx, {
    kind: 'agent',
    targetId: agentId,
    name: agent.name,
    avatarId: undefined,
  })
  if (agent.avatarId) await Avatars.removeIfUnreferenced(ctx, agent.avatarId)
}

export async function generateAvatarUploadUrl(ctx: AuthMutationCtx) {
  return ctx.storage.generateUploadUrl()
}

export async function confirmAvatarUpload(
  ctx: AuthMutationCtx,
  { agentId, avatarId }: { agentId: Id<'agents'>; avatarId: Id<'avatars'> },
) {
  const agent = await requireOwned(ctx, agentId)
  await ctx.db.patch(agentId, { avatarId })
  await syncDisplayProfile(ctx, {
    kind: 'agent',
    targetId: agentId,
    name: agent.name,
    avatarId,
  })
  if (agent.avatarId) await Avatars.removeIfUnreferenced(ctx, agent.avatarId)
}

async function requireOwned(ctx: AuthMutationCtx, agentId: Id<'agents'>) {
  const agent = await ctx.db.get(agentId)
  if (!agent || agent.ownerId !== ctx.userId) error('Not found', 404)
  return agent
}
