import type { Id } from '@cv/convex/_generated/dataModel'
import { executeCompact, sendMessage } from '@cv/convex/model/chat/send'
import { _complete } from '@cv/convex/model/stream/lifecycleTerminal'
import type { StreamExecutionArgs } from '@cv/convex/validators/streams'

import { skillsDatabase } from './skills-db'

export const sessionId = 'session' as Id<'sessions'>
export const userId = 'owner' as Id<'users'>

export function compactionFixture() {
  const state = skillsDatabase()
  const { db, rows } = state
  let clock = 10
  const insert = db.insert
  db.insert = (table, fields) =>
    insert(table, { _creationTime: clock++, ...fields })

  rows('sessions').push({
    _id: sessionId,
    ownerId: userId,
    activeAgentId: 'agent',
  })
  rows('agents').push({ _id: 'agent', ownerId: userId, name: 'Agent' })
  rows('sessionAgents').push({
    _id: 'link',
    sessionId,
    agentId: 'agent',
  })
  rows('userSessions').push({
    _id: 'member',
    sessionId,
    userId,
    role: 'owner',
  })
  rows('messages').push({
    _id: 'history',
    _creationTime: 1,
    sessionId,
    sender: { type: 'user', id: userId },
    role: 'user',
    status: 'done',
    contextEligible: true,
  })
  return state
}

type Fixture = ReturnType<typeof compactionFixture>

export async function beginCompaction(state: Fixture) {
  const session = await state.ctx.db.get(sessionId)
  const streamId = await executeCompact(state.ctx, session!, userId)
  const stream = await state.ctx.db.get(streamId!)
  return { streamId: streamId!, generation: stream!.generation }
}

export async function sendTestMessage(state: Fixture, silent = false) {
  return sendMessage(state.ctx, { sessionId, content: 'Next question', silent })
}

export async function finishTestStream(
  state: Fixture,
  execution: StreamExecutionArgs,
) {
  const stream = await state.ctx.db.get(execution.streamId)
  await state.ctx.db.patch(stream!.state.processingContentId!, {
    parts: [{ type: 'text', text: 'Compacted history' }],
  })
  await _complete(state.ctx, execution)
}
