import type { Id } from '../../_generated/dataModel'
import type { MutationCtx } from '../../_generated/server'
import { reserveOrDebounceTurn } from '../chat/reserve'
import { canDelegate } from '../documents/tools'
import { insertMessage } from '../messageContents'
import { syncActivity } from '../messages'
import { getSessionWithWorkspace } from '../session/folderContext'
import { getActiveStream } from '../session/memberships'
import { availableSessionAgent } from './lifecycleReservations'
import type { TaskContext } from './subagentTasks'

function messageInput(input: unknown) {
  if (!input || typeof input !== 'object') return
  const { task, message } = input as Record<string, unknown>
  if (typeof task !== 'string' || typeof message !== 'string') return
  if (task.trim() && message.trim()) return { task: task.trim(), message: message.trim() }
}

async function messageTarget(
  ctx: MutationCtx,
  { stream, spawnable, session: parent }: TaskContext,
  sessionId: Id<'sessions'>,
) {
  const session = await getSessionWithWorkspace(ctx, sessionId)
  if (!session || session.parent?.sessionId !== stream.sessionId) return
  const target = await availableSessionAgent(ctx, session)
  if (!target) return
  const allowed = session.documentTargets
    ? target._id === stream.agentId
      && await canDelegate(ctx, stream, parent, session.documentTargets)
    : spawnable.some(agent => agent._id === target._id)
  if (!allowed) return

  const activeStream = await getActiveStream(ctx, sessionId)
  if (activeStream?.state.phase === 'stopping' || activeStream?.stopAt) return
  if (activeStream && activeStream.agentId !== target._id) return
  return { session, activeStream }
}

/** Sends plain text as the parent agent, without parsing user commands. */
export async function sendTaskMessage(
  ctx: MutationCtx,
  context: TaskContext,
  input: unknown,
) {
  const request = messageInput(input)
  if (!request) return { errorText: 'A task name and message are required.' }

  const { task, message } = request
  const { children, stream } = context
  const sessionId = children.get(task)
  if (!sessionId) return { errorText: `Unknown task "${task}".` }
  const target = await messageTarget(ctx, context, sessionId)
  if (!target) return { errorText: `Task "${task}" is unavailable.` }
  const { session, activeStream } = target

  const parts = [{ type: 'text', text: message }]
  const { messageId } = await insertMessage(ctx, {
    sessionId,
    sender: { type: 'agent', id: stream.agentId },
    role: 'user',
    status: 'done',
  }, parts)
  await syncActivity(ctx, sessionId, parts)

  const started = await reserveOrDebounceTurn(ctx, {
    session,
    messageId,
    activeStream,
    invokedBy: stream.invokedBy,
    silent: false,
  })
  if (started) {
    await ctx.db.patch(started, {
      reportToParent: true,
      changeGroupId: stream.changeGroupId ?? String(stream._id),
    })
  } else if (activeStream) {
    await ctx.db.patch(activeStream._id, { reportToParent: true })
  }
  return { output: `Message sent to "${task}". Its report will arrive later.` }
}
