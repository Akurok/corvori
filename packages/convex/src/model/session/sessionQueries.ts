import { parseSessionSearch } from '@cv/core/session-search/parse'
import { toDisplayName } from '@cv/core/utils/names'

import type { Doc, Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { type AuthQueryCtx } from '../../functions'
import { minRole } from '../../lib/roles'
import type { SessionMode } from '../../validators/sessionModes'
import type { ListSessionsArgs } from '../../validators/sessions'
import { resolveAuthor } from './authorProfiles'
import { readFolderTrail } from './folderTree'
import { getMember, getMembership } from './memberships'
import { sessionListQuery, sessionSearchMatcher } from './sessionSearch'
import { getApprovals, getApprovalState, getState } from './state'
import type { SessionListItem, SessionParticipant } from './types'

export async function list(
  ctx: AuthQueryCtx,
  args: ListSessionsArgs,
): Promise<{
  page: SessionListItem[]
  isDone: boolean
  continueCursor: string
}> {
  const { text, clauses } = parseSessionSearch(args.search ?? '')
  const query = sessionListQuery(ctx, args, text)
  const visible = args.showHidden
    ? query
    : query.filter((q) => q.neq(q.field('userHidden'), true))
  const result = await visible.paginate(args.paginationOpts)
  const matches = await sessionSearchMatcher(ctx, clauses)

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
      )
      return (await matches(item)) ? item : null
    }),
  )

  return {
    ...result,
    page: page.filter((item): item is SessionListItem => item !== null),
  }
}

export async function toListItem(
  ctx: AuthQueryCtx,
  session: Doc<'sessions'>,
  userHidden?: boolean,
  pinned?: boolean,
  personalFolderId?: Id<'sessionFolders'>,
): Promise<SessionListItem> {
  const members = await ctx.db
    .query('userSessions')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', session._id))
    .collect()

  const users = await Promise.all(
    members.map(async (member): Promise<SessionParticipant> => {
      const profile = await resolveAuthor(ctx, session._id, {
        type: 'user',
        id: member.userId,
      })
      return {
        id: member.userId,
        kind: 'user',
        name: toDisplayName(profile?.name),
        avatarId: profile?.avatarId,
      }
    }),
  )

  const links = await ctx.db
    .query('sessionAgents')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', session._id))
    .collect()

  const agents = await Promise.all(
    links.map(async (link): Promise<SessionParticipant | null> => {
      const agent = await ctx.db.get(link.agentId)
      if (!agent) return null
      const profile = await resolveAuthor(ctx, session._id, {
        type: 'agent',
        id: agent._id,
      })
      return {
        id: agent._id,
        kind: 'agent',
        name: toDisplayName(profile?.name),
        avatarId: profile?.avatarId,
      }
    }),
  )

  const participants = [
    ...users,
    ...agents.filter((agent): agent is SessionParticipant => agent !== null),
  ]

  const folderId =
    session.ownerId === ctx.userId ? session.folderId : personalFolderId

  const folder = folderId ? await ctx.db.get(folderId) : null

  const folderPath = folder
    ? (await readFolderTrail(ctx, folder._id, ctx.userId))
        .map((f) => f.name)
        .join(' / ')
    : undefined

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

export async function getLogUrls(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const member = await getMember(ctx, sessionId, ctx.userId)
  if (!member) return null

  const state = await getState(ctx, sessionId)
  return {
    logUrl: state?.log ? await ctx.storage.getUrl(state.log) : null,
    cacheDiagnostics: state?.cacheDiagnostics ?? [],
  }
}

/** The slice of a session's hot state the UI renders. */
export async function getStateView(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const member = await getMember(ctx, sessionId, ctx.userId)
  if (!member) return null

  const state = await getState(ctx, sessionId)
  return {
    toolApprovals: await getApprovals(ctx, sessionId),
    usage: state?.usage,
    hasLog: Boolean(state?.log || state?.cacheDiagnostics?.length),
  }
}

export async function getPermissions(
  ctx: AuthQueryCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const member = await getMember(ctx, sessionId, ctx.userId)
  if (!member) return null

  const { approvals, exactShellDetails, ownerId } = await getApprovalState(ctx, sessionId)
  const canRevoke = minRole(ctx.role, 'admin')
    && (ownerId === sessionId || Boolean(await getMembership(ctx, ownerId, ctx.userId)))

  return {
    canRevoke,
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
  const member = await getMembership(ctx, sessionId, ctx.userId)
  if (!member) return null

  const session = await ctx.db.get(sessionId)
  return session ? session.mode ?? 'normal' : null
}
