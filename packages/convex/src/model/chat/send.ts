import { parseFileMentions } from '@cv/core/mentions/parse'
import { replyQuoteFields } from '@cv/core/reply-quote'
import { parseShellCommand, unescapeShellPrefix } from '@cv/core/shell/command'
import type { WorkspaceLinkSnapshot } from '@cv/core/types/workspace'
import { toDisplayName } from '@cv/core/utils/names'
import { clampLinkSnapshot } from '@cv/core/workspace/snapshot'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { error } from '../../errors'
import type { AuthMutationCtx } from '../../functions'
import { minRole } from '../../lib/roles'
import type { SendMessageArgs } from '../../validators/messages'
import { insertMessage } from '../messageContents'
import { messagePreview, partsHaveScript, syncActivity } from '../messages'
import { notificationPreviewFromParts, notifyUserMessage } from '../notifications/records'
import { createPlanLinkPart, getBySession as getPlan, type PlanLinkPart } from '../plans'
import { reserveSegmentEvaluation } from '../promptEvaluation/reserve'
import { resolveAuthor } from '../session/authorProfiles'
import * as Memberships from '../session/memberships'
import { wakeAttachmentTurn } from '../stream/execution'
import { latestHistoryAnchor } from '../stream/historyBoundary'
import { CLIENT_SEND_ID, findAttachmentSend, findDeliveredSend, ownsDeliveredSend, requireAttachmentSend } from './attachmentSendRecords'
import { resolveSender } from './identities'
import { loadMessageAttachments } from './messageAttachments'
import { injectDueReminders } from './reminders'
import { resolveReplyQuotes } from './replies'
import { latestMessageId, reserveOrDebounceTurn, reserveResumableStream, reserveStream } from './reserve'
import { runShellCommand } from './shell'
import { maybeInsertStarters } from './starters'

export async function sendMessage(
  ctx: AuthMutationCtx,
  args: SendMessageArgs,
  taskRunId?: Id<'scheduledTaskRuns'>,
) {
  const { session, membership } = await Memberships.requireMember(
    ctx,
    args.sessionId,
    ctx.userId,
  )

  Memberships.requireEnabled(session)

  const role = args.role ?? 'user'
  const now = Date.now()

  const pendingSend = args.attachmentSendId
    ? await loadPendingSend(ctx, args)
    : undefined
  if (pendingSend && 'messageId' in pendingSend) return pendingSend.messageId

  // Attachment sends consume slow mode when the reservation is accepted.
  if (role === 'user' && !pendingSend) {
    const remainingMs = slowModeRemainingMs(
      membership,
      session.settings?.slowModeMs,
      now,
    )
    if (remainingMs > 0) {
      error(`Slow mode: wait ${Math.ceil(remainingMs / 1000)}s`, 429)
    }
  }

  if (!pendingSend) await assertClientSendIdAvailable(ctx, args)

  const activeStream = await Memberships.getActiveStream(ctx, args.sessionId)
  const command = role === 'user' && !taskRunId ? parseShellCommand(args.content) : null
  const { attachments, content: messageText } = await loadMessageAttachments(
    ctx,
    args,
    command === null,
  )

  if (!messageText.trim() && attachments.length === 0) {
    error('Message is empty')
  }

  await maybeInsertStarters(ctx, session)
  await injectDueReminders(ctx, session, ctx.userId)

  const silent = args.silent ?? false

  if (command !== null) {
    return runShellCommand(ctx, {
      session,
      membership,
      clientSendId: args.clientSendId,
      command,
      silent,
      hasAttachments: attachments.length > 0,
    })
  }

  const content = taskRunId ? messageText : unescapeShellPrefix(messageText)

  const resolvedLinks = minRole(ctx.role, 'admin') && membership.role === 'owner'
    ? args.fileLinks
    : undefined
  const fileLinkParts = resolvedLinks || session.workspace
    ? snapshotFileLinkParts(parseFileMentions(content), resolvedLinks)
    : []

  const parts = [
    ...(await dirtyPlanLinkParts(ctx, args.sessionId)),
    ...attachments.map(({ attachment, embed }) => ({
      type: 'file',
      url: `attachment:${attachment._id}`,
      attachmentId: attachment._id,
      mediaType: attachment.mediaType,
      filename: attachment.filename,
      embed,
    })),
    ...fileLinkParts,
    ...(content.trim() ? [{ type: 'text', text: content.trim() }] : []),
  ]

  const sender = await resolveSender(ctx, session, role)

  const quotes = await resolveReplyQuotes(ctx, args)

  const { messageId, segments } = await insertMessage(
    ctx,
    {
      sessionId: args.sessionId,
      clientSendId: args.clientSendId,
      sender,
      role,
      ...replyQuoteFields(quotes),
      status: 'done',
    },
    parts,
  )

  await Promise.all(
    attachments.map(({ attachment }) =>
      ctx.db.patch(attachment._id, {
        messageId,
        ...(pendingSend && { pendingSendId: undefined }),
      })
    ),
  )
  if (pendingSend) await ctx.db.delete(pendingSend._id)

  // A long send may comprise several segments, each evaluated on its own row
  for (const [segmentIndex, segmentParts] of segments.entries()) {
    await reserveSegmentEvaluation(ctx, {
      messageId,
      invokerId: ctx.userId,
      origin: role === 'user' ? 'userSend' : undefined,
      parts: segmentParts,
      version: 1,
      segmentIndex,
    })
  }
  const trackSendAt = role === 'user' && !pendingSend
  const members = await syncActivity(ctx, args.sessionId, parts, {
    now,
    session,
    ...(trackSendAt
      ? { senderMembershipId: membership._id, lastSendAt: now }
      : {}),
  })

  if (sender.type === 'user') {
    const profile = role === 'system'
      ? null
      : await resolveAuthor(ctx, args.sessionId, sender)
    const sessionTitle = session.title
      || session.firstMessagePreview
      || messagePreview(parts)
      || 'New chat'
    await notifyUserMessage(ctx, {
      sessionId: args.sessionId,
      senderId: sender.id,
      members,
      sessionTitle,
      actorName: role === 'system' ? 'System' : toDisplayName(profile?.name),
      actorAvatarId: profile?.avatarId,
      preview: notificationPreviewFromParts(parts, 'Sent an attachment'),
      sourceMessageId: messageId,
    })
  }

  await reserveOrDebounceTurn(ctx, {
    session,
    messageId,
    invokedBy: ctx.userId,
    silent,
    activeStream,
    deferTitle: role === 'user' && partsHaveScript(parts),
    taskRunId,
  })
  if (pendingSend) await wakeAttachmentTurn(ctx, args.sessionId)

  return messageId
}

async function loadPendingSend(ctx: AuthMutationCtx, args: SendMessageArgs) {
  const { clientSendId, sessionId, attachmentSendId } = args
  if (
    !clientSendId
    || !attachmentSendId
    || (args.role && args.role !== 'user')
  ) error('Invalid attachment send', 400)

  if (parseShellCommand(args.content) !== null) {
    error('Shell commands cannot carry attachments', 400)
  }

  const delivered = await findDeliveredSend(ctx, { sessionId, clientSendId })
  if (delivered && ownsDeliveredSend(delivered, ctx.userId)) {
    return { messageId: delivered._id }
  }

  const send = await requireAttachmentSend(
    ctx,
    attachmentSendId,
    sessionId,
    ctx.userId,
  )
  if (send.clientSendId !== clientSendId) {
    error('Invalid attachment send', 409)
  }

  const staged = send.slots.map(({ attachmentId }) => attachmentId)
  const supplied = (args.attachments ?? [])
    .flatMap((input) => 'id' in input ? [input.id] : [])
  if (
    staged.length !== supplied.length
    || staged.some((id, index) => id !== supplied[index])
  ) error('Attachments are not ready', 409)

  return send
}

async function assertClientSendIdAvailable(
  ctx: MutationCtx,
  {
    sessionId,
    clientSendId,
  }: Pick<SendMessageArgs, 'sessionId' | 'clientSendId'>,
) {
  if (clientSendId === undefined) return

  if (!CLIENT_SEND_ID.test(clientSendId)) error('Invalid client send ID', 400)

  const key = { sessionId, clientSendId }
  const existing = await findDeliveredSend(ctx, key)
  const pending = await findAttachmentSend(ctx, key)

  if (existing || pending) error('Client send ID is already in use', 409)
}

export async function invokeAgent(
  ctx: AuthMutationCtx,
  { sessionId }: { sessionId: Id<'sessions'> },
) {
  const { session } = await Memberships.requireMember(
    ctx,
    sessionId,
    ctx.userId,
  )

  Memberships.requireEnabled(session)
  await Memberships.requireNonBlockingStream(ctx, sessionId)

  if (await Memberships.getActiveStream(ctx, sessionId)) return null
  if (!session.activeAgentId) error('No active agent', 409)

  await maybeInsertStarters(ctx, session)

  return reserveStream(ctx, {
    sessionId,
    agentId: session.activeAgentId,
    invokedBy: ctx.userId,
    boundaryId: await latestMessageId(ctx, sessionId),
    command: { kind: 'invoke' },
  })
}

export async function executeResume(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
  invokedBy: Id<'users'>,
) {
  const sessionId = session._id

  const message = await latestResumableAgentMessage(ctx, sessionId)
  if (!message) error('No agent message to continue', 404)
  if (message.sender.type !== 'agent') {
    error('Assistant message has no original agent', 409)
  }

  const boundary = await latestMessageBefore(
    ctx,
    sessionId,
    message._creationTime,
  )

  return reserveResumableStream(ctx, {
    sessionId,
    agentId: message.sender.id,
    invokedBy,
    messageId: message._id,
    boundaryId: boundary?._id,
    suppressFollowUp: true,
  })
}

export async function executeCompact(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
  invokedBy: Id<'users'>,
  instructions?: string,
  options?: {
    boundaryId?: Id<'messages'>
    preserveContextBoundary?: boolean
    followUpAfterCompact?: boolean
    autoCompact?: boolean
  },
) {
  if (!session.activeAgentId) error('No active agent', 409)

  return reserveStream(ctx, {
    sessionId: session._id,
    agentId: session.activeAgentId,
    invokedBy,
    boundaryId: options?.boundaryId ?? (await latestMessageId(ctx, session._id)), // prettier-ignore
    command: {
      kind: 'compact',
      instructions,
      preserveContextBoundary: options?.preserveContextBoundary,
      followUpAfterCompact: options?.followUpAfterCompact,
      autoCompact: options?.autoCompact,
    },
  })
}

export async function executeImpersonate(
  ctx: MutationCtx,
  session: Doc<'sessions'>,
  invokedBy: Id<'users'>,
  instructions?: string,
) {
  if (!session.activeAgentId) error('No active agent', 409)

  return reserveStream(ctx, {
    sessionId: session._id,
    agentId: session.activeAgentId,
    invokedBy,
    boundaryId: await latestMessageId(ctx, session._id),
    command: { kind: 'impersonate', instructions },
  })
}

type SnapshotLink = WorkspaceLinkSnapshot<Id<'_storage'>>
type ResolvedFileLink = { path: string; snapshot?: SnapshotLink }
type FileLinkPart = { type: 'file-link'; path: string; snapshot?: SnapshotLink }

/** A manual user edit marks the plan dirty and the next send injects it again. */
async function dirtyPlanLinkParts(
  ctx: AuthMutationCtx,
  sessionId: Id<'sessions'>,
): Promise<PlanLinkPart[]> {
  const plan = await getPlan(ctx, sessionId)
  if (!plan?.dirty) return []

  await ctx.db.patch(plan._id, { dirty: false })
  return [createPlanLinkPart(plan)]
}

function snapshotFileLinkParts(
  mentionPaths: string[],
  resolved: ResolvedFileLink[] | undefined,
): FileLinkPart[] {
  if (resolved) return resolvedFileLinkParts(resolved)
  return [...new Set(mentionPaths)].map((path) => ({ type: 'file-link', path }))
}

function resolvedFileLinkParts(resolved: ResolvedFileLink[]): FileLinkPart[] {
  const seen = new Set<string>()
  const parts: FileLinkPart[] = []
  for (const { path, snapshot: raw } of resolved) {
    // Reapply the cap instead of trusting the client
    const snapshot = raw ? clampLinkSnapshot(raw) : undefined
    const canonical = snapshot?.path ?? path
    if (seen.has(canonical)) continue
    seen.add(canonical)
    parts.push(
      snapshot
        ? { type: 'file-link', path: canonical, snapshot }
        : { type: 'file-link', path: canonical },
    )
  }
  return parts
}

async function latestResumableAgentMessage(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
) {
  const messages = await ctx.db
    .query('messages')
    .withIndex('by_sessionId_status_contextEligible', (q) =>
      q
        .eq('sessionId', sessionId)
        .eq('status', 'done')
        .eq('contextEligible', true))
    .order('desc')
    .collect()

  return messages.find(
    (message) =>
      message.role === 'assistant'
      && message.type !== 'summary'
      && message.sender.type === 'agent',
  )
}

export async function latestMessageBefore(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
  creationTime: number,
) {
  return latestHistoryAnchor(ctx, sessionId, creationTime)
}

/** Milliseconds the member must still wait before sending again under slow mode. */
export function slowModeRemainingMs(
  membership: { lastSendAt?: number },
  slowModeMs: number | undefined,
  now: number,
): number {
  return !slowModeMs || slowModeMs <= 0 || !membership.lastSendAt
    ? 0
    : Math.max(0, membership.lastSendAt + slowModeMs - now)
}
