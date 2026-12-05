import * as ToolNames from '@cv/core/tool-names'
import type { MessageRole } from '@cv/core/types'
import { systemNote } from '@cv/core/utils/blocks'
import { inline } from '@cv/core/utils/strings'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import type { SessionMode } from '../../validators/sessionModes'
import {
  deleteVersions,
  insertMessage,
  invalidateCompletedHistory,
} from '../messageContents'
import {
  reserveMessageEvaluation,
  reserveSegmentEvaluation,
} from '../promptEvaluation/reserve'
import { removeForSession as removeSessionCache } from '../session/cache'
import type { Session } from '../session/types'
import { sessionToolNames } from '../tool/selection'
import type { MessageExtra } from './types'

export type NoteSender = {
  agent: Doc<'agents'>
}

export type HiddenNote = {
  type: NonNullable<Doc<'messages'>['type']>
  role: MessageRole
  content: string
  /** The payload for `type`. */
  extra?: Doc<'messages'>['extra']
}

/** Resolves the session's active agent as the sender of injected notes. */
export async function resolveNoteSender(
  ctx: MutationCtx,
  session: Session,
): Promise<NoteSender | null> {
  if (!session.activeAgentId) return null

  const agent = await ctx.db.get(session.activeAgentId)
  if (!agent) return null

  return { agent }
}

/**
 * Persists a note the agent reads as history but the user only sees as a chip.
 * Call before computing a fresh history boundary that should include it.
 */
export async function insertHiddenNote(
  ctx: MutationCtx,
  session: Session,
  invokerId: Id<'users'>,
  sender: NoteSender,
  note: HiddenNote,
) {
  const parts = [{ type: 'text', text: note.content }]
  const { messageId, contentId } = await insertMessage(
    ctx,
    {
      sessionId: session._id,
      sender: { type: 'agent', id: sender.agent._id },
      role: note.role,
      status: 'done',
      type: note.type,
      hidden: true,
      extra: note.extra,
    },
    parts,
  )
  if (note.type === 'reminder' && note.extra && 'id' in note.extra) {
    await reserveMessageEvaluation(ctx, {
      agent: sender.agent,
      sessionId: session._id,
      invokedBy: invokerId,
      messageId,
      contentId,
      origin: 'reminder',
      promptId: note.extra.id,
      hidden: true,
      parts,
    })
    return messageId
  }
  await reserveSegmentEvaluation(ctx, {
    messageId,
    invokerId,
    parts,
    version: 1,
    segmentIndex: 0,
  })
  return messageId
}

export type ModeNoteAudience = {
  /** The agent has planning tools enabled. */
  planTools: boolean
  /** The session is a delegated sub-agent session. */
  subagent: boolean
}

// TODO make these user-configurable
export function modeNoteBody(
  mode: SessionMode,
  { planTools, subagent }: ModeNoteAudience,
): string[] {
  if (mode !== 'plan') {
    return [
      'Plan mode is no longer active.',
      'Read-only restrictions are lifted and all of your tools are available again.',
    ]
  }

  if (!planTools) {
    return [
      inline`Plan mode is now active. You CANNOT make any changes: no file writes,
        no edits, no mutating commands.`,
      '',
      '- Research the request with the read-only tools available to you.',
      '- Report what you found and what you would do in your reply.',
    ]
  }

  if (subagent) {
    return [
      inline`Plan mode is now active for this delegated task. You CANNOT make any
        changes: no file writes, no edits, no mutating commands.`,
      '',
      '- Explore using the available read-only tools and commands.',
      inline`- The session plan is shared with the delegating agent. Contribute to it
        with the write_plan and edit_plan tools when your task calls for it.`,
      inline`- You cannot exit plan mode or present the plan for approval. When done,
        write your findings as your final message. It is returned to the delegating
        agent as your report.`,
    ]
  }

  return [
    inline`Plan mode is now active. You CANNOT make any changes: no file writes,
      no edits, no mutating commands.`,
    '',
    '- Explore using the available read-only tools and commands.',
    inline`- Author the plan with the write_plan tool, and refine specific sections
      with edit_plan as your understanding deepens. Keep the plan concise, concrete,
      and actionable: context, approach, steps, critical files, verification.`,
    inline`- When the plan is ready, call exit_plan_mode to present it for approval.
      If approval is denied, keep researching and refining the plan.`,
  ]
}

export function buildModeNoteContent(
  mode: SessionMode,
  audience: ModeNoteAudience,
) {
  return systemNote(...modeNoteBody(mode, audience))
}

type ModeTransition = MessageExtra['mode']

export type ModeAnnouncement = {
  remove: boolean
  insert: ModeTransition | null
}

/**
 * Decides what the transcript tail should say about the session mode.
 * A trailing chip nobody consumed is rewritten instead of stacked.
 */
export function decideModeNote({
  next,
  announced,
  trailing,
}: {
  next: SessionMode
  announced: SessionMode
  trailing?: ModeTransition
}): ModeAnnouncement {
  if (trailing) {
    if (trailing.to === next) return { remove: false, insert: null }
    return trailing.from === next
      ? { remove: true, insert: null }
      : { remove: true, insert: { from: trailing.from, to: next } }
  }

  return announced === next
    ? { remove: false, insert: null }
    : { remove: false, insert: { from: announced, to: next } }
}

/** Announces a mode transition, deferring manual changes to a user send. */
export async function injectModeNote(
  ctx: MutationCtx,
  session: Session,
  invokerId: Id<'users'>,
  { afterUserSend = false } = {},
) {
  if (session.modeNotePendingSend) {
    if (!afterUserSend) return
    await ctx.db.patch(session._id, { modeNotePendingSend: undefined })
  }

  const next = session.mode ?? 'normal'
  const announced = session.announcedMode ?? 'normal'
  if (announced === next) return

  const trailing = await trailingModeNote(ctx, session._id)

  const { remove, insert } = decideModeNote({
    next,
    announced,
    trailing: trailing?.extra as ModeTransition | undefined,
  })
  if (!remove && !insert) return

  // If the sender is missing, leave announcedMode stale and defer to a later turn
  const sender = insert ? await resolveNoteSender(ctx, session) : null
  if (insert && !sender) return

  if (trailing && remove) {
    await invalidateCompletedHistory(ctx, trailing)
    await deleteVersions(ctx, trailing._id)
    await ctx.db.delete(trailing._id)
  }

  let noteId: Id<'messages'> | undefined
  if (insert && sender) {
    const tools = await sessionToolNames(
      ctx,
      session._id,
      sender.agent,
      invokerId,
    )
    noteId = await insertHiddenNote(ctx, session, invokerId, sender, {
      type: 'mode',
      role: 'system',
      content: buildModeNoteContent(next, {
        planTools: Array.isArray(tools) && tools.includes(ToolNames.WRITE_PLAN_TOOL_NAME),
        subagent: !!session.parent,
      }),
      extra: afterUserSend ? { ...insert, afterUserSend } : insert,
    })
  }

  await ctx.db.patch(session._id, { announcedMode: next })
  return noteId
}

/** Marks the mode as unannounced so the next turn states it again. */
export async function clearAnnouncedMode(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
) {
  await ctx.db.patch(sessionId, { announcedMode: undefined })
}

/** Refreshes the request prefix and mode after the history floor changes. */
export async function refreshHistoryContext(
  ctx: MutationCtx,
  sessionId: Id<'sessions'>,
) {
  await clearAnnouncedMode(ctx, sessionId)
  await removeSessionCache(ctx, sessionId)
}

/** The newest message, when it is a mode chip nothing has answered yet. */
async function trailingModeNote(ctx: MutationCtx, sessionId: Id<'sessions'>) {
  const newest = await ctx.db
    .query('messages')
    .withIndex('by_sessionId', (q) => q.eq('sessionId', sessionId))
    .order('desc')
    .first()

  return newest?.type === 'mode' ? newest : null
}

type Workspace = Session['workspace']

export const WORKSPACE_CHANGE_GUIDANCE =
  'The filesystem context changed. Re-read files you need; do not rely on earlier paths or file contents.'

export function buildWorkspaceNoteContent(
  previous: Workspace,
  next: Workspace,
  names?: readonly string[],
) {
  if (!previous && !next) return ''
  return workspaceNoteBody(previous, next, names).join('\n')
}

function workspaceNoteBody(
  previous: Workspace,
  next: Workspace,
  names?: readonly string[],
): string[] {
  const shell = !names || names.includes(ToolNames.SHELL_TOOL_NAME)

  const files =
    !names ||
    names.some((name) =>
      [
        ToolNames.READ_FILE_TOOL_NAME,
        ToolNames.WRITE_FILE_TOOL_NAME,
        ToolNames.EDIT_FILE_TOOL_NAME,
      ].includes(name),
    )

  if (!next) {
    return [
      'This session has no folder source directories.',
      'Earlier filesystem context no longer applies.',
    ]
  }

  const personalFileGuidance = next.agentOnly
    ? 'Use agent:// paths, relative paths, or absolute paths for personal files.'
    : 'Use agent:// paths for personal files.'
  const personal = next.agentHome
    ? [
        'Your persistent personal folder is agent://.',
        ...(files ? [personalFileGuidance] : []),
        ...(shell ? ['Use cwd: "agent://" for shell commands.'] : []),
      ]
    : ['No personal folder is currently available.']

  if (next.agentOnly) return personal

  const otherSources = (next.sources ?? []).filter(
    (source) => source.path !== next.path,
  )

  return [
    ...personal,
    ...(previous?.agentHome && !next.agentHome
      ? ['Your personal folder is no longer available.']
      : []),
    `Folder: "${next.label}". Primary source: ${next.path}.`,
    ...(files ? ['Relative file paths resolve from the primary source.'] : []),
    ...(shell
      ? ['The shell working directory defaults to the primary source.']
      : []),
    ...(otherSources.length
      ? [
          'Other accessible source directories:',
          ...otherSources.map((source) => `- ${source.path}`),
          'Use absolute paths for other source directories.',
        ]
      : []),
    ...(previous ? [WORKSPACE_CHANGE_GUIDANCE] : []),
  ]
}
