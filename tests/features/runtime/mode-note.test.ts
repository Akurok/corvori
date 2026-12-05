/// <reference types="bun-types" />
import type { Id } from '@cv/convex/_generated/dataModel'
import {
  buildModeNoteContent,
  decideModeNote,
} from '@cv/convex/model/chat/notes'
import { invokeAgent, sendMessage } from '@cv/convex/model/chat/send'
import { getMemberMode } from '@cv/convex/model/session/sessionQueries'
import { setMode } from '@cv/convex/model/session/sessionSettings'
import { _claim } from '@cv/convex/model/stream/lifecycleClaims'
import { _recordStep } from '@cv/convex/model/stream/lifecycleProgress'
import { _getProviderHistory } from '@cv/convex/model/stream/reads'
import { describe, expect, test } from 'bun:test'
import { skillsDatabase } from '~/tests/helpers/skills-db'

const withTools = { planTools: true, subagent: false }

describe('mode note', () => {
  test('plan mode states the restriction and the planning loop', () => {
    const content = buildModeNoteContent('plan', withTools)

    expect(content).toStartWith('<system-note>')
    expect(content).toEndWith('</system-note>')
    expect(content).toContain('CANNOT make any changes')
    expect(content).toContain('write_plan')
    expect(content).toContain('exit_plan_mode')
  })

  test('without the planning tools it never names them', () => {
    const content = buildModeNoteContent('plan', {
      planTools: false,
      subagent: false,
    })

    expect(content).toContain('CANNOT make any changes')
    expect(content).not.toContain('write_plan')
    expect(content).not.toContain('exit_plan_mode')
  })

  test('a sub-agent reports back instead of exiting plan mode', () => {
    const content = buildModeNoteContent('plan', {
      planTools: true,
      subagent: true,
    })

    expect(content).toContain('delegating agent')
    expect(content).toContain('write_plan')
    expect(content).not.toContain('exit_plan_mode')
  })

  test('normal mode lifts the restriction', () => {
    const content = buildModeNoteContent('normal', withTools)

    expect(content).toContain('Plan mode is no longer active')
    expect(content).not.toContain('CANNOT')
  })
})

describe('decideModeNote', () => {
  test('announces a change nothing has stated yet', () => {
    expect(decideModeNote({ next: 'plan', announced: 'normal' })).toEqual({
      remove: false,
      insert: { from: 'normal', to: 'plan' },
    })
  })

  test('stays silent when the transcript already states the mode', () => {
    expect(decideModeNote({ next: 'plan', announced: 'plan' })).toEqual({
      remove: false,
      insert: null,
    })
  })

  // A trailing chip means no turn consumed it, so it is rewritten in place
  test('a round trip back to the starting mode leaves no chip', () => {
    // normal -> plan -> normal, with nothing in between
    expect(
      decideModeNote({
        next: 'normal',
        announced: 'plan',
        trailing: { from: 'normal', to: 'plan' },
      }),
    ).toEqual({ remove: true, insert: null })
  })

  test('a trailing chip that already states the mode is left alone', () => {
    expect(
      decideModeNote({
        next: 'plan',
        announced: 'plan',
        trailing: { from: 'normal', to: 'plan' },
      }),
    ).toEqual({ remove: false, insert: null })
  })
})

const sessionId = 'session' as Id<'sessions'>

function transcript() {
  const { ctx, db, rows } = skillsDatabase()
  let time = 0
  const insert = db.insert
  db.insert = (table, fields) =>
    insert(table, { _creationTime: ++time, ...fields })
  rows('sessions').push({
    _id: sessionId,
    ownerId: ctx.userId,
    activeAgentId: 'agent',
    title: 'Planning chat',
  })
  rows('agents').push({ _id: 'agent', ownerId: ctx.userId, name: 'Agent' })
  rows('sessionAgents').push({ _id: 'link', sessionId, agentId: 'agent' })
  rows('userSessions').push({
    _id: 'owner',
    sessionId,
    userId: ctx.userId,
    role: 'owner',
  })
  return { ctx, rows }
}

test('exposes composer mode only to session members', async () => {
  const { ctx } = transcript()
  await expect(getMemberMode(ctx, { sessionId })).resolves.toBe('normal')
  await setMode(ctx, { sessionId, mode: 'plan' })
  await expect(getMemberMode(ctx, { sessionId })).resolves.toBe('plan')
  const outsider = { ...ctx, userId: 'outsider' as Id<'users'> }
  await expect(getMemberMode(outsider, { sessionId })).resolves.toBeNull()
})

test('announces manual plan mode after the next user message and within its turn', async () => {
  const { ctx, rows } = transcript()
  await setMode(ctx, { sessionId, mode: 'plan' })
  expect(rows('sessions')[0]?.mode).toBe('plan')
  await expect(sendMessage(ctx, { sessionId, content: ' ' })).rejects.toThrow(
    'Message is empty',
  )
  expect(rows('messages')).toHaveLength(0)

  const prompt = await sendMessage(ctx, { sessionId, content: 'Make a plan' })
  const [user, note] = rows('messages')
  expect(rows('messages')).toHaveLength(2)
  expect(user?._id).toBe(prompt)
  expect(note).toMatchObject({
    type: 'mode',
    hidden: true,
    extra: { from: 'normal', to: 'plan', afterUserSend: true },
  })
  const noteId = note!._id as Id<'messages'>

  const stream = rows('streams')[0]!
  const execution = {
    streamId: stream._id as Id<'streams'>,
    generation: stream.generation as number,
  }
  const claimed = await _claim(ctx, execution)
  expect(claimed?.contextBoundaryMessageId).toBe(noteId)
  expect(claimed?.command).toMatchObject({ kind: 'invoke', mode: 'plan' })
  const history = await _getProviderHistory(ctx, execution)
  expect(history.map(({ _id }) => _id)).toEqual([prompt, noteId])
  expect(rows('messages').filter(({ type }) => type === 'mode')).toHaveLength(1)
})

test('an invocation or continuation alone does not announce a manual mode toggle', async () => {
  const { ctx, rows } = transcript()
  await setMode(ctx, { sessionId, mode: 'plan' })
  const streamId = (await invokeAgent(ctx, { sessionId }))!
  const generation = rows('streams')[0]!.generation as number
  const execution = { streamId, generation }
  expect(await _claim(ctx, execution)).toBeTruthy()
  expect(await _recordStep(ctx, { ...execution, interruptible: true })).toBe(
    true,
  )
  expect(rows('messages').filter(({ type }) => type === 'mode')).toHaveLength(0)

  await setMode(ctx, { sessionId, mode: 'normal' })
  await sendMessage(ctx, { sessionId, content: 'Hello', silent: true })
  expect(rows('messages').filter(({ type }) => type === 'mode')).toHaveLength(0)
})
