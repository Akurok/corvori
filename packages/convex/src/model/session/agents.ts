import type { Id } from '../../_generated/dataModel'
import type { QueryCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthMutationCtx, AuthQueryCtx } from '../../functions'
import { modelOverrideView } from '../agent/modelOverride'
import { rememberSelection } from '../agent/selection'
import { getByOwnerId } from '../settings'
import { stopForSession } from '../stream/lifecycle'
import { getAccess, requireEnabled, requireMember, requireNonBlockingStream } from './memberships'
import { announcePresence } from './presence'

type Args = {
  sessionId: Id<'sessions'>
  agentId: Id<'agents'>
}

export async function list(
  ctx: AuthQueryCtx,
  { sessionId }: Omit<Args, 'agentId'>,
) {
  if (!(await getAccess(ctx, sessionId, ctx.userId))) return []

  const links = await ctx.db
    .query('sessionAgents')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .collect()

  return Promise.all(
    links.map(async (link) => {
      const agent = await ctx.db.get(link.agentId)
      return (
        agent && {
          _id: agent._id,
          name: agent.name,
          avatarId: agent.avatarId,
          modelOverride: agent.modelOverride,
          overrideModel: agent.modelOverride
            ? await modelOverrideView(ctx, agent.ownerId, agent.modelOverride)
            : undefined,
          customCss: agent.customCss,
          scrollMode: agent.scrollMode,
          mathMode: agent.mathMode,
          chatWidth: agent.chatWidth,
          codeBlockHighlighting: agent.codeBlockHighlighting,
          codeBlockLineNumbers: agent.codeBlockLineNumbers,
          theme: agent.theme ?? (await getByOwnerId(ctx, agent.ownerId))?.theme,
        }
      )
    }),
  ).then((agents) => agents.filter(Boolean))
}

export async function link(ctx: AuthMutationCtx, args: Args) {
  const { session } = await requireMember(ctx, args.sessionId, ctx.userId)

  requireOwnerAdministrationWhenDisabled(session, ctx.userId)

  const agent = await requireAgent(ctx, args.agentId)
  if (agent.ownerId !== ctx.userId) error('Forbidden', 403)

  const existing = await findLink(ctx, args)
  if (existing) return

  await ctx.db.insert('sessionAgents', { ...args, addedBy: ctx.userId })
  await announcePresence(ctx, {
    sessionId: args.sessionId,
    participant: { type: 'agent', id: args.agentId },
    event: 'joined',
  })
}

export async function unlink(ctx: AuthMutationCtx, args: Args) {
  const { session } = await requireMember(ctx, args.sessionId, ctx.userId)

  requireOwnerAdministrationWhenDisabled(session, ctx.userId)

  const agent = await requireAgent(ctx, args.agentId)
  if (session.ownerId !== ctx.userId && agent.ownerId !== ctx.userId) {
    error('Forbidden', 403)
  }

  const link = await findLink(ctx, args)
  if (!link) return

  if (session.activeAgentId === args.agentId) {
    await ctx.db.patch(session._id, {
      activeAgentId: undefined,
    })
    await stopForSession(ctx, args.sessionId)
  }

  await ctx.db.delete(link._id)
  await announcePresence(ctx, {
    sessionId: args.sessionId,
    participant: { type: 'agent', id: args.agentId },
    event: 'left',
  })
}

export async function activate(ctx: AuthMutationCtx, args: Args) {
  const { session } = await requireMember(ctx, args.sessionId, ctx.userId)

  requireEnabled(session)

  await requireNonBlockingStream(ctx, args.sessionId)

  if (!(await findLink(ctx, args))) {
    error('Agent is not linked', 409)
  }

  const isActive = session.activeAgentId === args.agentId
  if (!isActive) {
    const agent = await requireAgent(ctx, args.agentId)
    await rememberSelection(ctx, agent)
  }

  await ctx.db.patch(args.sessionId, {
    activeAgentId: isActive ? undefined : args.agentId,
  })
  if (isActive) await stopForSession(ctx, args.sessionId)
}

export async function findLink(ctx: QueryCtx, args: Args) {
  return ctx.db
    .query('sessionAgents')
    .withIndex('by_sessionId_agentId',
      (q) => q.eq('sessionId', args.sessionId).eq('agentId', args.agentId))
    .unique()
}

async function requireAgent(
  ctx: AuthQueryCtx | AuthMutationCtx,
  agentId: Id<'agents'>,
) {
  const agent = await ctx.db.get(agentId)
  if (!agent) error('Not found', 404)
  return agent
}

function requireOwnerAdministrationWhenDisabled(
  session: { settings?: { disabled?: boolean }; ownerId: Id<'users'> },
  userId: Id<'users'>,
) {
  if (session.settings?.disabled && session.ownerId !== userId) {
    error('Session is disabled', 409)
  }
}
