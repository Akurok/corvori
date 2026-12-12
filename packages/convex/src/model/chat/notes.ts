import type { MessageRole } from '@cv/core/types'
import { systemNote } from '@cv/core/utils/blocks'
import { inline } from '@cv/core/utils/strings'

import type { Doc, Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import type { SessionMode } from '../../validators/sessionModes'
import { insertMessage } from '../messageContents'
import { reserveMessageEvaluation, reserveSegmentEvaluation } from '../promptEvaluation/reserve'
import type { Session } from '../session/types'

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
  /** The agent can ask the user questions through the ask tool. */
  canAsk?: boolean
  /** The agent has planning tools enabled. */
  planTools: boolean
  /** The session is a delegated sub-agent session. */
  subagent: boolean
}

// TODO make these user-configurable
export function modeNoteBody(
  mode: SessionMode,
  { canAsk, planTools, subagent }: ModeNoteAudience,
): string[] {
  if (mode !== 'plan') {
    return [
      'Plan mode is no longer active.',
      'The read-only restrictions from Plan mode are lifted.',
    ]
  }

  if (subagent) {
    return [
      inline`Plan mode is now active for this delegated task. You CANNOT make any
        changes: no file writes, no edits, no mutating commands.`,
      '',
      '- Explore using the available read-only tools and commands.',
      inline`- Use the shared plan as context and report suggested changes to the
        delegating agent in your final message.`,
    ]
  }

  const guidance = [
    inline`Plan mode is now active. You CANNOT make any changes: no file writes,
      no edits, no mutating commands.`,
    '',
    planTools
      ? '- Explore using the available read-only tools and commands.'
      : '- Research the request with the read-only tools available to you.',
  ]
  if (canAsk) {
    guidance.push(
      '- Use the `ask` tool to clarify requirements or get a decision from the user.',
    )
  }
  if (!planTools) {
    return [...guidance, '- Report what you found and what you would do in your reply.']
  }
  return [
    ...guidance,
    inline`- When ready for review, use write_plan through exec for the full plan or
      edit_plan through exec for targeted revisions.`,
  ]
}

export function buildModeNoteContent(
  mode: SessionMode,
  audience: ModeNoteAudience,
) {
  return systemNote(...modeNoteBody(mode, audience))
}
