import type { QueryCtx } from '../../_generated/server'
import type { Doc, Id } from '../../_generated/dataModel'
import { error } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import { minRole } from '../../lib/roles'
import * as Memberships from '../session/memberships'

export function assertRangeDeletable(
  ctx: Pick<AuthMutationCtx, 'userId' | 'role'>,
  range: Doc<'messages'>[],
  session: Doc<'sessions'>,
) {
  for (const message of range) {
    if (message.status === 'processing') {
      error('Message is being processed', 409)
    }
    requireDeletableSender(ctx, message, session)
  }
}

export async function requireMessageMutation(
  ctx: QueryCtx & Pick<AuthMutationCtx, 'userId' | 'role'>,
  messageId: Id<'messages'>,
  options?: { allowResetCancellation?: boolean },
) {
  const message = await ctx.db.get(messageId)
  if (!message) error('Not found', 404)

  const { session } = await Memberships.requireMember(
    ctx,
    message.sessionId,
    ctx.userId,
  )

  if (!options?.allowResetCancellation || !isQueuedContextReset(message)) {
    await Memberships.requireNonBlockingStream(ctx, message.sessionId)
  }

  if (session.settings?.disabled && session.ownerId !== ctx.userId) {
    error('Session is disabled', 409)
  }

  if (message.status === 'processing') {
    error('Message is being processed', 409)
  }

  requireDeletableSender(ctx, message, session)

  return { message, session }
}

function isQueuedContextReset({ type, extra }: Doc<'messages'>) {
  return (
    type === 'command'
    && extra
    && 'status' in extra
    && extra.name === 'new'
    && extra.status === 'queued'
  )
}

type Caller = Pick<AuthMutationCtx, 'userId' | 'role'>

/** Session owners and moderators may remove anyone's messages. */
function canModerate(caller: Caller, session: Doc<'sessions'>) {
  return session.ownerId === caller.userId || minRole(caller.role, 'moderator')
}

function requireDeletableSender(
  ctx: Caller,
  message: Doc<'messages'>,
  session: Doc<'sessions'>,
) {
  if (canModerate(ctx, session)) return

  // Join/leave notices are a session record, not their participant's message
  if (message.type === 'presence' || message.sender.type === 'archived') {
    error('Forbidden', 403)
  }

  const othersMessage = message.sender.type === 'user'
    && message.sender.id !== ctx.userId
  if (othersMessage) error('Forbidden', 403)
}

export function requireEditable(message: Doc<'messages'>) {
  if (message.type === 'presence') error('Message is not editable', 400)
}
