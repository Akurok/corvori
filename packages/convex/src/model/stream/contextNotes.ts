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

type ContextType = 'skills' | 'workspace' | 'mcp' | 'capabilities' | 'sandbox'

export type ContextNoteFingerprints = {
  contextId: string
  mcp?: string
  workspace?: string
  skills?: string
  sandbox?: string
}

const CONTEXT_NOTE_TYPES = ['mcp', 'workspace', 'skills', 'sandbox'] as const
type CachedContextType = (typeof CONTEXT_NOTE_TYPES)[number]

const WORKSPACE_CHANGE_GUIDANCE =
  'The filesystem context changed. Re-read files you need; do not rely on earlier paths or file contents.'

/** Records immutable context while deduplicating retries and unchanged snapshots. */
export async function prepareContextNote(
  ctx: MutationCtx,
  args: PrepareContextNoteArgs,
  type: ContextType,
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
  if ((args.contextId || type === 'sandbox') && unchanged) return true

  const content = contextNoteContent(args.content, type, previous)
  const noteId = unchanged
    ? undefined
    : await insertContextNote(ctx, stream, { ...args, content }, type)

  if (type === 'sandbox') return true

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
  if (type === 'sandbox') return false
  if (type === 'mcp') return stream.mcpContextFingerprint === args.fingerprint
  return type === 'skills'
    ? stream.skillContextPrepared
      && stream.skillToolkitFingerprint === args.toolkitFingerprint
    : stream.workspaceContextPrepared
}

function contextPatch(
  type: Exclude<ContextType, 'sandbox'>,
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
) {
  const note = systemNote(content)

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
        ...((type === 'mode' || type === 'capabilities' || type === 'sandbox') && {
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
  ctx: QueryCtx,
  stream: Doc<'streams'>,
  type: ContextType,
  contextId?: string,
  boundary?: Awaited<ReturnType<typeof resolveHistoryBoundary>>,
) {
  if (type === 'sandbox') return latestSandboxContext(ctx, stream, contextId, boundary)
  if (contextId) {
    const after = boundary?.resetAt
      ?? (await latestContextReset(ctx, stream.sessionId, historyUpperBound(stream)))
        ?._creationTime
      ?? 0
    return ctx.db
      .query('messages')
      .withIndex('by_sessionId_type_status', (q) =>
        q
          .eq('sessionId', stream.sessionId)
          .eq('type', type)
          .eq('status', 'done')
          .gt('_creationTime', after))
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

  const { floor, upper } = boundary ?? await resolveHistoryBoundary(ctx, stream)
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

/** Uses the same history boundary and version rules as provider history. */
async function latestSandboxContext(
  ctx: QueryCtx,
  stream: Doc<'streams'>,
  contextId?: string,
  boundary?: Awaited<ReturnType<typeof resolveHistoryBoundary>>,
) {
  const { floor, upper } = boundary ?? await resolveHistoryBoundary(ctx, stream)
  const notes = ctx.db.query('messages')
    .withIndex('by_sessionId_type_status', q =>
      q
        .eq('sessionId', stream.sessionId)
        .eq('type', 'sandbox')
        .eq('status', 'done')
        .gt('_creationTime', floor))
    .filter(q =>
      q.and(
        q.eq(q.field('contextEligible'), true),
        q.eq(q.field('sender.id'), stream.agentId),
        q.eq(q.field('extra.contextId'), contextId),
        q.or(
          q.lte(q.field('_creationTime'), upper),
          q.eq(q.field('extra.anchorMessageId'), stream.state.processingMessageId),
        ),
      )
    )
    .order('desc')
  for await (const note of notes) {
    if (await contextNoteMatchesVersion(ctx, note)) return note
  }
  return null
}

/** Reads the latest context-note fingerprints for a warm contextId in parallel. */
export async function latestContextFingerprints(
  ctx: QueryCtx,
  stream: Doc<'streams'>,
  contextId: string,
  boundary?: Awaited<ReturnType<typeof resolveHistoryBoundary>>,
): Promise<ContextNoteFingerprints> {
  const current = boundary ?? await resolveHistoryBoundary(ctx, stream)
  const [mcp, workspace, skills, sandbox] = await Promise.all(
    CONTEXT_NOTE_TYPES.map((type) =>
      latestContext(ctx, stream, type, contextId, current)
    ),
  )
  return {
    contextId,
    mcp: contextFingerprint(mcp, stream.agentId),
    workspace: contextFingerprint(workspace, stream.agentId),
    skills: contextFingerprint(skills, stream.agentId),
    sandbox: contextFingerprint(sandbox, stream.agentId),
  }
}

function contextFingerprint(
  message: Doc<'messages'> | null,
  agentId: Id<'agents'>,
) {
  if (message?.sender.id !== agentId || !message.extra) return undefined
  return 'fingerprint' in message.extra ? message.extra.fingerprint : undefined
}

/** Checks whether a context note mutation would be a no-op for the current step. */
export function contextNoteUnchanged(
  stream: Doc<'streams'>,
  cached: ContextNoteFingerprints | undefined,
  type: CachedContextType,
  fingerprint: string,
  contextId?: string,
  toolkitFingerprint?: string,
) {
  if (contextId) {
    return cached?.contextId === contextId && cached[type] === fingerprint
  }
  if (type === 'sandbox') return false
  if (type === 'mcp') return stream.mcpContextFingerprint === fingerprint
  if (type === 'skills') {
    return Boolean(stream.skillContextPrepared)
      && stream.skillToolkitFingerprint === toolkitFingerprint
  }
  return Boolean(stream.workspaceContextPrepared)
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

export async function prepareSandboxContext(
  ctx: MutationCtx,
  args: PrepareContextNoteArgs,
) {
  return prepareContextNote(ctx, args, 'sandbox')
}
