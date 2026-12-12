import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error, sanitizeChatError } from '../../errors'
import type { AuthMutationCtx, AuthQueryCtx } from '../../functions'
import type {
  DeferredCommandName,
  QueuedCommand,
} from '../../validators/commands'
import { deleteVersions, insertMessage } from '../messageContents'
import { removeForSession as removeSessionCache } from '../session/cache'
import * as Memberships from '../session/memberships'
import { getState, patchState } from '../session/state'
import { insertCommandChip, markCommandChip } from './commandChips'
import { findQueuedCompaction, startQueuedCompaction } from './compactionQueue'
import { executeEval } from './controls'
import { executeCompact, executeImpersonate, executeResume } from './send'

/** How many commands a session may keep waiting for an idle moment. */
const MAX_QUEUED_COMMANDS = 10

type CommandInvocation = {
  name: DeferredCommandName
  argument?: string
  requestId?: string
}

export function compact(
  ctx: AuthMutationCtx,
  {
    sessionId,
    extraInstructions,
  }: { sessionId: Id<'sessions'>; extraInstructions?: string },
) {
  return invokeCommand(ctx, sessionId, {
    name: 'compact',
    argument: extraInstructions,
  })
}

export function resetContext(
  ctx: AuthMutationCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  return invokeCommand(ctx, sessionId, { name: 'new' })
}

export function impersonate(
  ctx: AuthMutationCtx,
  {
    sessionId,
    extraInstructions,
  }: { sessionId: Id<'sessions'>; extraInstructions?: string },
) {
  return invokeCommand(ctx, sessionId, {
    name: 'impersonate',
    argument: extraInstructions,
  })
}

export function resumeAgentMessage(
  ctx: AuthMutationCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  return invokeCommand(ctx, sessionId, { name: 'resume' })
}

export function resetSessionCache(
  ctx: AuthMutationCtx,
  { sessionId, requestId }: { sessionId: Id<'sessions'>; requestId?: string },
) {
  return invokeCommand(ctx, sessionId, { name: 'eval', requestId })
}

/** Whether the caller's requested command is still waiting to run. */
export async function isCommandQueued(
  ctx: AuthQueryCtx,
  { sessionId, requestId }: { sessionId: Id<'sessions'>; requestId: string },
) {
  await Memberships.requireMember(ctx, sessionId, ctx.userId)
  const queue = (await getState(ctx, sessionId))?.commandQueue ?? []

  return queue.some(
    (entry) => entry.invokedBy === ctx.userId && entry.requestId === requestId,
  )
}

/** Runs a command or queues it while the session has an active stream. */
async function invokeCommand(
  ctx: AuthMutationCtx,
  sessionId: Id<'sessions'>,
  command: CommandInvocation,
) {
  const { session } = await Memberships.requireMember(
    ctx,
    sessionId,
    ctx.userId,
  )
  Memberships.requireEnabled(session)

  const active = await Memberships.getActiveStream(ctx, sessionId)
  const queue = (await getState(ctx, sessionId))?.commandQueue ?? []
  if (command.name === 'compact') {
    if (active?.command.kind === 'compact') {
      error('Compaction is already running', 409)
    }
    if (await findQueuedCompaction(ctx, queue)) {
      error('Compaction is already queued', 409)
    }
  }
  const defer = Boolean(active)
  if (defer && queue.length >= MAX_QUEUED_COMMANDS) {
    error('Too many commands are already waiting', 409)
  }

  const messageId = needsCommandChip(command.name, defer)
    ? await insertCommandChip(
        ctx,
        sessionId,
        ctx.userId,
        command,
        defer ? 'queued' : 'ran',
      )
    : undefined
  const entry: QueuedCommand = {
    ...command,
    invokedBy: ctx.userId,
    ...(messageId && { messageId }),
  }

  if (defer) {
    await patchState(ctx, sessionId, { commandQueue: [...queue, entry] })
    return { queued: true }
  }

  await executeCommand(ctx, session, entry)
  return { queued: false }
}

function needsCommandChip(name: DeferredCommandName, defer: boolean) {
  return (
    name === 'compact' || name === 'impersonate' || (name === 'new' && defer)
  )
}

/** Runs everything that has been waiting, until the session gets busy again. */
export async function drainCommandQueue(
  ctx: MutationCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const session = await ctx.db.get(sessionId)
  if (!session) return

  let queue = (await getState(ctx, sessionId))?.commandQueue ?? []
  while (queue.length > 0) {
    if (await Memberships.getActiveStream(ctx, sessionId)) break

    if (queue.some(({ name }) => name === 'compact')) {
      if (await startQueuedCompaction(ctx, session)) return
      queue = (await getState(ctx, sessionId))?.commandQueue ?? []
      continue
    }
    const [entry, ...rest] = queue
    queue = rest
    // A command that fails is not retried forever
    await patchState(ctx, sessionId, { commandQueue: queue })
    await runQueuedCommand(ctx, session, entry)
  }
}

async function runQueuedCommand(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
  entry: QueuedCommand,
) {
  // Deleting a visible chip is how the user cancels its waiting command
  if (entry.messageId && !(await ctx.db.get(entry.messageId))) return

  try {
    await executeCommand(ctx, session, entry)
    if (entry.messageId && entry.name !== 'new') {
      await markCommandChip(ctx, entry.messageId, 'ran')
    }
  } catch (err) {
    if (entry.messageId) {
      await markCommandChip(
        ctx,
        entry.messageId,
        'failed',
        sanitizeChatError(err),
      )
    }
  }
}

function executeCommand(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
  { name, argument, invokedBy, messageId }: QueuedCommand,
) {
  switch (name) {
    case 'compact':
      return executeCompact(ctx, session, invokedBy, argument)
    case 'new':
      return executeContextReset(ctx, session._id, invokedBy, messageId)
    case 'impersonate':
      return executeImpersonate(ctx, session, invokedBy, argument)
    case 'resume':
      return executeResume(ctx, session, invokedBy)
    case 'eval':
      return executeEval(ctx, session)
  }
}

async function executeContextReset(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  invokedBy: Id<'users'>,
  queuedChipId?: Id<'messages'>,
) {
  await removeSessionCache(ctx, sessionId)
  if (queuedChipId) {
    await deleteVersions(ctx, queuedChipId)
    await ctx.db.delete(queuedChipId)
  }

  await insertMessage(
    ctx,
    {
      sessionId,
      sender: { type: 'user', id: invokedBy },
      role: 'system',
      status: 'done',
      type: 'contextReset',
      hidden: true,
    },
    [],
  )
}
