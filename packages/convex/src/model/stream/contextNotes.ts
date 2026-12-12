import { isContextNote } from '@cv/core/context-notes'
import { systemNote, systemReminder } from '@cv/core/utils/blocks'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx, QueryCtx } from '../../_generated/server'
import type { PrepareContextNoteArgs } from '../../validators/streams'
import type { MessageExtra } from '../chat/types'
import { insertMessage, withParts } from '../messageContents'
import { ownsExecution } from '../stream/execution'
import { historyUpperBound, latestContextReset, resolveHistoryBoundary } from './historyBoundary'
import type { RunningStream } from './types'

type ContextType = 'skills' | 'workspace' | 'mcp' | 'capabilities'

const WORKSPACE_CHANGE_GUIDANCE =
  'The filesystem context changed. Re-read files you need; do not rely on earlier paths or file contents.'

/** Records immutable context while deduplicating retries and unchanged snapshots. */
export async function prepareContextNote(
  ctx: MutationCtx,
  args: PrepareContextNoteArgs,
  type: ContextType,
  additionalNote?: string,
  force = false,
) {
  const stream = await ctx.db.get(args.streamId)
  if (!ownsExecution(stream, args)) return false

  if (!args.contextId && contextPrepared(stream, args, type)) return true

  const user = await ctx.db.get(stream.invokedBy)
  const agent = await ctx.db.get(stream.agentId)
  if (!agent || !user) return false

  const previous = force ? null : await latestContext(ctx, stream, type, args.contextId)
  const unchanged = matchesContext(previous, stream.agentId, args.fingerprint)
  if (args.contextId && unchanged) return true

  const content = contextNoteContent(
    args.content,
    type,
    previous,
    additionalNote,
  )
  const noteId = unchanged
    ? undefined
    : await insertContextNote(ctx, stream, { ...args, content }, type)

  await ctx.db.patch(stream._id, {
    ...contextPatch(type, args.fingerprint, noteId),
    ...(type === 'skills' && {
      skillToolkitFingerprint: args.toolkitFingerprint,
    }),
  })

  return true
}

function contextPrepared(
  stream: Doc<'streams'>,
  args: PrepareContextNoteArgs,
  type: ContextType,
) {
  if (type === 'mcp') return stream.mcpContextFingerprint === args.fingerprint
  return type === 'skills'
    ? stream.skillContextPrepared
      && stream.skillToolkitFingerprint === args.toolkitFingerprint
    : stream.workspaceContextPrepared
}

function contextPatch(
  type: ContextType,
  fingerprint: string,
  noteId?: Id<'messages'>,
) {
  switch (type) {
    case 'capabilities':
      return {}
    case 'mcp':
      return { mcpContextFingerprint: fingerprint, mcpContextMessageId: noteId }
    case 'skills':
      return { skillContextPrepared: true, skillContextMessageId: noteId }
    case 'workspace':
      return {
        workspaceContextPrepared: true,
        workspaceContextMessageId: noteId,
      }
  }
}

/** Formats a context note and any related guidance. */
function contextNoteContent(
  content: string,
  type: ContextType,
  previous: Doc<'messages'> | null,
  additionalNote?: string,
) {
  const note = systemNote(content)

  if (additionalNote) return `${note}\n\n${systemNote(additionalNote)}`

  if (!previous) return note

  const guidance = type === 'workspace'
    ? WORKSPACE_CHANGE_GUIDANCE
    : type === 'skills'
    ? 'Skill availability or content changed. Only use skills from the current catalog. Re-read the SKILL.md files you need; previously loaded instructions may be stale.'
    : undefined

  return guidance ? `${note}\n\n${systemReminder(guidance)}` : note
}

function matchesContext(
  previous: Doc<'messages'> | null,
  agentId: Id<'agents'>,
  fingerprint: string,
) {
  if (previous?.sender.id !== agentId || !previous.extra) return false
  return (
    'fingerprint' in previous.extra
    && previous.extra.fingerprint === fingerprint
  )
}

async function insertContextNote(
  ctx: MutationCtx,
  stream: RunningStream,
  args: PrepareContextNoteArgs,
  type: ContextType,
) {
  return insertAnchoredNote(ctx, stream, type, args.content, {
    fingerprint: args.fingerprint,
    contextId: args.contextId,
    ...(args.capabilities && { capabilities: args.capabilities }),
    ...(type === 'workspace' && {
      label: args.label,
      sessionFiles: args.sessionFiles,
    }),
  })
}

export async function insertAnchoredNote(
  ctx: MutationCtx,
  stream: RunningStream,
  type: ContextType | 'mode',
  content: string,
  extra: NonNullable<Doc<'messages'>['extra']>,
) {
  const anchor = await ctx.db.get(stream.state.processingMessageId)
  const anchorPartCount = anchor
    ? (await withParts(ctx, anchor)).parts.length
    : 0 // prettier-ignore

  const placement = anchor
    ? { anchor, kind: 'contextNote' as const }
    : undefined
  const { messageId } = await insertMessage(
    ctx,
    {
      sessionId: stream.sessionId,
      sender: { type: 'agent', id: stream.agentId },
      role: 'system',
      status: 'done',
      hidden: true,
      type,
      extra: {
        ...extra,
        anchorPartCount,
        anchorMessageId: stream.state.processingMessageId,
        ...((type === 'mode' || type === 'capabilities') && {
          anchorVersion: anchor?.selectedVersion,
        }),
      },
    },
    [{ type: 'text', text: content }],
    placement,
  )

  return messageId
}

/** Keeps a context announcement with the version that received it. */
export async function contextNoteMatchesVersion(
  ctx: QueryCtx,
  { extra }: Doc<'messages'>,
) {
  if (!extra || !('anchorVersion' in extra) || extra.anchorVersion === undefined) {
    return true
  }
  if (!extra.anchorMessageId) return true
  const anchor = await ctx.db.get(extra.anchorMessageId)
  return anchor?.selectedVersion === extra.anchorVersion
}

/** Reads the last mode instruction available to this turn, including live notes. */
export async function latestModeContext(ctx: QueryCtx, stream: RunningStream) {
  const { floor, upper } = await resolveHistoryBoundary(ctx, stream)
  const notes = ctx.db.query('messages')
    .withIndex('by_sessionId_type_status', q =>
      q
        .eq('sessionId', stream.sessionId)
        .eq('type', 'mode')
        .eq('status', 'done')
        .gt('_creationTime', floor))
    .filter(q =>
      q.and(
        q.eq(q.field('contextEligible'), true),
        q.or(
          q.lte(q.field('_creationTime'), upper),
          q.eq(q.field('extra.anchorMessageId'), stream.state.processingMessageId),
        ),
      )
    )

  let latest: Doc<'messages'> | undefined
  for await (const note of notes) {
    if (latest && latest.position >= note.position) continue
    if (await contextNoteMatchesVersion(ctx, note)) latest = note
  }
  return latest?.extra as MessageExtra['mode'] | undefined
}

async function latestContext(
  ctx: MutationCtx,
  stream: Doc<'streams'>,
  type: ContextType,
  contextId?: string,
) {
  if (contextId) {
    const upper = historyUpperBound(stream)
    const reset = await latestContextReset(ctx, stream.sessionId, upper)
    return ctx.db
      .query('messages')
      .withIndex('by_sessionId_type_status', (q) =>
        q
          .eq('sessionId', stream.sessionId)
          .eq('type', type)
          .eq('status', 'done')
          .gt('_creationTime', reset?._creationTime ?? 0))
      .filter((q) =>
        q.and(
          q.eq(q.field('contextEligible'), true),
          q.eq(q.field('sender.id'), stream.agentId),
          q.eq(q.field('extra.contextId'), contextId),
        )
      )
      .order('desc')
      .first()
  }

  const { floor, upper } = await resolveHistoryBoundary(ctx, stream)
  if (floor >= upper) return null

  return ctx.db
    .query('messages')
    .withIndex('by_sessionId_type_status',
      (q) => q.eq('sessionId', stream.sessionId).eq('type', type).eq('status', 'done'))
    .filter((q) =>
      q.and(
        q.eq(q.field('contextEligible'), true),
        q.gt(q.field('_creationTime'), floor),
        q.lte(q.field('_creationTime'), upper),
      )
    )
    .order('desc')
    .first()
}

/** Removes local ordering references when copying an already ordered transcript. */
export function portableContextExtra(
  message: Pick<Doc<'messages'>, 'type' | 'extra'>,
) {
  if (
    !isContextNote(message.type)
    || !message.extra
    || !('anchorMessageId' in message.extra)
  ) {
    return message.extra
  }
  const { anchorMessageId: _anchor, ...extra } = message.extra
  if (!('anchorVersion' in extra)) return extra
  const { anchorVersion: _version, ...portable } = extra
  return portable
}

/** Records the resolved filesystem context without rewriting the request prefix. */
export async function prepareWorkspaceContext(
  ctx: MutationCtx,
  args: PrepareContextNoteArgs,
) {
  return prepareContextNote(ctx, args, 'workspace')
}

export async function prepareMcpContext(
  ctx: MutationCtx,
  args: PrepareContextNoteArgs,
) {
  return prepareContextNote(ctx, args, 'mcp')
}
