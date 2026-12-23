import { parseSessionSearch } from '@cv/core/session-search/parse'
import { toDisplayName } from '@cv/core/utils/names'

import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import { type AuthQueryCtx } from '../../functions'
import { minRole } from '../../lib/roles'
import type { SessionMode } from '../../validators/sessionModes'
import type { ListSessionsArgs } from '../../validators/sessions'
import { type LiveProfile, type LiveSender, mergeAuthorProfile, readLiveProfile } from './authorProfiles'
import { getAccess, getMember } from './memberships'
import { type FolderTrailReader, sessionListQuery, sessionSearchMatcher } from './sessionSearch'
import { getApprovals, getApprovalState, getState } from './state'
import type { SessionListItem, SessionParticipant, SidebarSessionItem } from './types'

type ListPageCache = {
  liveProfile: (sender: LiveSender) => Promise<LiveProfile>
  folderTrail: FolderTrailReader
}

function createListPageCache(ctx: AuthQueryCtx): ListPageCache {
  const liveProfiles = new Map<string, Promise<LiveProfile>>()
  const folders = new Map<Id<'sessionFolders'>, Promise<Doc<'sessionFolders'> | null>>()
  const trails = new Map<Id<'sessionFolders'>, Promise<Doc<'sessionFolders'>[] | null>>()

  const getFolder = (id: Id<'sessionFolders'>) => {
    let cached = folders.get(id)
    if (!cached) {
      cached = ctx.db.get(id)
      folders.set(id, cached)
    }
    return cached
  }

  const folderTrail: FolderTrailReader = (id) => {
    let cached = trails.get(id)
    if (!cached) {
      cached = (async () => {
        const leaf = await getFolder(id)
        if (!leaf) return null
        if (leaf.ownerId !== ctx.userId) error('Folder not found', 404)

        const trail: Doc<'sessionFolders'>[] = [leaf]
        const seen = new Set<string>([leaf._id])
        let current = leaf.parentId
        while (current) {
          if (seen.has(current)) error('Invalid folder hierarchy', 409)
          seen.add(current)
          const folder = await getFolder(current)
          if (!folder || folder.ownerId !== ctx.userId) {
            error('Folder not found', 404)
          }
          trail.unshift(folder)
          current = folder.parentId
        }
        return trail
      })()
      trails.set(id, cached)
    }
    return cached
  }

  return {
    liveProfile: (sender) => {
      const key = `${sender.type}:${sender.id}`
      let cached = liveProfiles.get(key)
      if (!cached) {
        cached = readLiveProfile(ctx, sender)
        liveProfiles.set(key, cached)
      }
      return cached
    },
    folderTrail,
  }
}

export async function list(
  ctx: AuthQueryCtx,
  args: ListSessionsArgs,
): Promise<{
  page: SessionListItem[]
  isDone: boolean
  continueCursor: string
}> {
  const { text, clauses } = parseSessionSearch(args.search ?? '')
  const result = await sessionListQuery(ctx, args, text).paginate(
    args.paginationOpts,
  )
  const cache = createListPageCache(ctx)
  const matches = await sessionSearchMatcher(ctx, clauses, cache.folderTrail)

  const page = await Promise.all(
    result.page.map(async (row) => {
      const session = await ctx.db.get(row.sessionId)
      if (!session || session.parent) return null
      const item = await toListItem(
        ctx,
        session,
        row.userHidden,
        row.pinned,
        row.folderId,
        cache,
      )
      return (await matches(item)) ? item : null
    }),
  )

  return {
    ...result,
    page: page.filter((item): item is SessionListItem => item !== null),
  }
}

async function listSessionUserIds(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
): Promise<Id<'users'>[]> {
  const coldMembers = await ctx.db
    .query('sessionMembers')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .collect()
  if (coldMembers.length > 0) return coldMembers.map((member) => member.userId)

  const memberships = await ctx.db
    .query('userSessions')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .collect()
  return memberships.map((member) => member.userId)
}

export async function toListItem(
  ctx: AuthQueryCtx,
  session: Doc<'sessions'>,
  userHidden?: boolean,
  pinned?: boolean,
  personalFolderId?: Id<'sessionFolders'>,
  cache: ListPageCache = createListPageCache(ctx),
): Promise<SessionListItem> {
  const folderId = session.ownerId === ctx.userId ? session.folderId : personalFolderId

  const [memberUserIds, links, overrides, trail] = await Promise.all([
    listSessionUserIds(ctx, session._id),
    ctx.db
      .query('sessionAgents')
      .withIndex('by_sessionId', (q) => q.eq('sessionId', session._id))
      .collect(),
    ctx.db
      .query('sessionProfiles')
      .withIndex('by_sessionId_sender', (q) => q.eq('sessionId', session._id))
      .collect(),
    folderId ? cache.folderTrail(folderId) : Promise.resolve(null),
  ])

  const overrideBySender = new Map(
    overrides.map((override) => [
      `${override.sender.type}:${override.sender.id}`,
      override,
    ]),
  )

  const [users, agents] = await Promise.all([
    Promise.all(
      memberUserIds.map(async (userId): Promise<SessionParticipant> => {
        const live = await cache.liveProfile({ type: 'user', id: userId })
        const profile = mergeAuthorProfile(
          'user',
          overrideBySender.get(`user:${userId}`),
          live,
        )
        return {
          id: userId,
          kind: 'user',
          name: toDisplayName(profile.name),
          avatarId: profile.avatarId,
        }
      }),
    ),
    Promise.all(
      links.map(async (link): Promise<SessionParticipant | null> => {
        const live = await cache.liveProfile({
          type: 'agent',
          id: link.agentId,
        })
        if (!live.exists) return null
        const profile = mergeAuthorProfile(
          'agent',
          overrideBySender.get(`agent:${link.agentId}`),
          live,
        )
        return {
          id: link.agentId,
          kind: 'agent',
          name: toDisplayName(profile.name),
          avatarId: profile.avatarId,
        }
      }),
    ),
  ])

  const participants = [
    ...users,
    ...agents.filter((agent): agent is SessionParticipant => agent !== null),
  ]

  const folder = trail?.at(-1)
  const folderPath = trail?.map((f) => f.name).join(' / ')

  return {
    pinned: pinned || undefined,
    owned: session.ownerId === ctx.userId,
    folderId,
    folderName: folder?.name,
    folderPath,
    folderIcon: folder?.icon,
    _id: session._id,
    _creationTime: session._creationTime,
    title: session.title,
    activeAgentId: session.activeAgentId,
    lastMessageAt: session.lastMessageAt,
    lastMessagePreview: session.lastMessagePreview,
    firstMessagePreview: session.firstMessagePreview,
    participants,
    hidden: userHidden || undefined,
  }
}

export async function get(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const member = await getMember(ctx, sessionId, ctx.userId)
  return member?.session ?? null
}

/** Returns the sidebar row projection and folder ancestry for a single session. */
export async function getSidebarItem(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
): Promise<SidebarSessionItem | null> {
  const member = await getMember(ctx, sessionId, ctx.userId)
  if (!member || member.session.parent) return null

  const { session, membership } = member
  const folderId = session.ownerId === ctx.userId
    ? session.folderId
    : membership.folderId
  const cache = createListPageCache(ctx)
  const [item, trail] = await Promise.all([
    toListItem(
      ctx,
      session,
      membership.hidden,
      membership.pinned,
      membership.folderId,
      cache,
    ),
    folderId ? cache.folderTrail(folderId) : Promise.resolve(null),
  ])

  return {
    item,
    folderTrail: (trail ?? []).map((folder) => ({
      id: folder._id,
      pinned: folder.pinned || undefined,
    })),
  }
}

export async function getLogUrls(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const access = await getAccess(ctx, sessionId, ctx.userId)
  if (!access) return null

  const state = await getState(ctx, sessionId)
  return {
    logUrl: state?.log ? await ctx.storage.getUrl(state.log) : null,
  }
}

/** The slice of a session's hot state the UI renders. */
export async function getStateView(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const access = await getAccess(ctx, sessionId, ctx.userId)
  if (!access) return null

  const state = await getState(ctx, sessionId)
  const { sites, ...approvals } = await getApprovals(ctx, sessionId)
  return {
    toolApprovals: ctx.role === 'admin' && sites ? { ...approvals, sites } : approvals,
    usage: state?.usage,
    hasLog: Boolean(state?.log),
  }
}

export async function getPermissions(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const access = await getAccess(ctx, sessionId, ctx.userId)
  if (!access) return null

  const { approvals, exactShellDetails, ownerId } = await getApprovalState(ctx, sessionId)
  const canRevoke = minRole(ctx.role, 'admin')
    && (ownerId === sessionId || Boolean(await getAccess(ctx, ownerId, ctx.userId)))

  return {
    canRevoke,
    ...(canRevoke && approvals.sites?.length && { sites: approvals.sites }),
    commands: [...new Set(approvals.shell)],
    exactCommands: (approvals.shellExact ?? []).map(key => ({
      key,
      details: exactShellDetails?.[key],
    })),
    paths: approvals.paths ?? [],
  }
}

export async function getMode(
  ctx: QueryCtx,
  sessionId: Id<'sessions'>,
): Promise<SessionMode | null> {
  return (await ctx.db.get(sessionId))?.mode ?? null
}

export async function getMemberMode(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
): Promise<SessionMode | null> {
  const access = await getAccess(ctx, sessionId, ctx.userId)
  if (!access) return null

  const session = await ctx.db.get(sessionId)
  return session ? session.mode ?? 'normal' : null
}
