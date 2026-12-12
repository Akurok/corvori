/// <reference types="bun-types" />
import type { Id } from '@cv/convex/_generated/dataModel'
import { stopStream } from '@cv/convex/model/chat/controls'
import { buildModeNoteContent } from '@cv/convex/model/chat/notes'
import { retryMessage } from '@cv/convex/model/chat/retry'
import { getMemberMode, getMode } from '@cv/convex/model/session/sessionQueries'
import { setMode } from '@cv/convex/model/session/sessionSettings'
import { finishProviderStep, stepModeChanged } from '@cv/convex/model/stream/engineProgress'
import { _claim } from '@cv/convex/model/stream/lifecycleClaims'
import { _continue, _recordStep } from '@cv/convex/model/stream/lifecycleProgress'
import { _complete, _finalizeStopped } from '@cv/convex/model/stream/lifecycleTerminal'
import { describe, expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { rm } from 'node:fs/promises'
import { captureRequest } from '~/tests/helpers/provider-request'
import { skillRequests } from '~/tests/helpers/skill-requests'
import { skillsDatabase } from '~/tests/helpers/skills-db'
import { createTempDirectory } from '~/tests/helpers/temp-directory'

const withTools = { planTools: true, subagent: false }

describe('mode note', () => {
  test('plan mode states the restriction and the planning loop', () => {
    const content = buildModeNoteContent('plan', withTools)

    expect(content).toStartWith('<system-note>')
    expect(content).toEndWith('</system-note>')
    expect(content).toContain('CANNOT make any changes')
    expect(content).toContain('write_plan')
    expect(content).toContain('edit_plan through exec')
    expect(content).toContain('ends your turn when the exec batch settles')
    expect(content).not.toContain('exit_plan_mode')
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
    expect(content).not.toContain('write_plan')
    expect(content).not.toContain('exit_plan_mode')
  })

  test('normal mode lifts the restriction', () => {
    const content = buildModeNoteContent('normal', withTools)

    expect(content).toContain('Plan mode is no longer active')
    expect(content).not.toContain('CANNOT')
  })
})

const sessionId = 'session' as Id<'sessions'>

function transcript() {
  const { ctx, db, rows } = skillsDatabase()
  let time = 0
  const insert = db.insert
  db.insert = (table, fields) => insert(table, { _creationTime: ++time, ...fields })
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

async function planningChat() {
  const root = await createTempDirectory('live-plan-mode-')
  const f = skillRequests(root)
  f.agent.tools = ['plan']
  await f.db.patch('session', { folderId: undefined, title: 'Planning chat' })
  return {
    ...f,
    enable: () => setMode(f.ctx, { sessionId, mode: 'plan' }),
    disable: () => setMode(f.ctx, { sessionId, mode: 'normal' }),
    async dispose() {
      f.restore()
      await rm(root, { force: true, recursive: true })
    },
  }
}

type Request = NonNullable<
  Awaited<ReturnType<ReturnType<typeof skillRequests>['repeat']>>
>

async function expectPlanningRequest(request: Request) {
  expect(request.planMode).toBe(true)
  expect(request.toolRuntime!.wireDefinitions.map(({ name }) => name))
    .toEqual(['exec', 'list', 'info'])
  const payload = JSON.stringify(await captureRequest('openai', request))
  expect(payload).toContain('Plan mode is now active')
  expect(payload).toContain('use write_plan through exec')
  expect(payload).toContain('Enabled tools: write_plan, edit_plan.')
}

test('enters and leaves plan mode with matching instructions and provider tools', async () => {
  const f = await planningChat()
  try {
    await f.enable()
    expect(f.rows('messages')).toHaveLength(0)
    await expectPlanningRequest((await f.nextTurn('Draft a plan'))!)

    const same = (await f.repeat())!
    expect(JSON.stringify(same.messages).match(/Plan mode is now active/g)).toHaveLength(
      1,
    )

    await f.disable()
    const normal = (await f.repeat())!
    expect(normal.toolRuntime!.wireDefinitions).toHaveLength(0)
    const payload = JSON.stringify(await captureRequest('openai', normal))
    expect(payload).toContain('Plan mode is no longer active')
    expect(payload).toContain('Disabled tools: write_plan, edit_plan.')
    expect(f.rows('messages').filter(row => row.type === 'mode')).toHaveLength(2)
  } finally {
    await f.dispose()
  }
})

test('refreshes the Plan mode reminder as the ask tool becomes available or unavailable', async () => {
  const f = await planningChat()
  const reminder = 'You can use the `ask` tool'
  const planNote = (request: Request) =>
    request.messages.filter(message =>
      message.role === 'system' && message.content.includes('Plan mode is now active')
    ).at(-1)?.content
  try {
    await f.enable()
    const first = (await f.nextTurn('Draft a plan'))!
    expect(planNote(first)).not.toContain(reminder)

    f.agent.tools.push('ask')
    const enabled = (await f.repeat())!
    expect(enabled.toolRuntime!.current.names).toContain('ask')
    expect(planNote(enabled)).toContain(reminder)

    f.agent.tools.pop()
    const disabled = (await f.repeat())!
    expect(disabled.toolRuntime!.current.names).not.toContain('ask')
    expect(planNote(disabled)).not.toContain(reminder)
    expect(JSON.stringify(disabled.messages)).toContain('Disabled tools: ask.')
  } finally {
    await f.dispose()
  }
})

test('applies a mid-batch toggle after the exec result is settled', async () => {
  const f = await planningChat()
  try {
    f.agent.tools.push('todo')
    const first = (await f.nextTurn())!
    const output = f.rows('messageContents').find(row =>
      row.messageId === first.output._id
    )!
    const exec = {
      type: 'tool-exec',
      toolCallId: 'exec-1',
      input: { code: 'return null' },
    }
    output.parts = [{ ...exec, state: 'input-available' }]
    await f.enable()
    expect((await f.repeat())!.toolRuntime!.current.names).toContain('write_plan')
    expect(f.rows('messages').filter(row => row.type === 'mode')).toHaveLength(0)

    output.parts = [{ ...exec, state: 'output-available', output: null }]
    const settled = (await f.repeat())!
    expect(settled.toolRuntime!.wireDefinitions).toEqual(
      first.toolRuntime!.wireDefinitions,
    )
    const payload = JSON.stringify(await captureRequest('openai', settled))
    expect(payload).toContain('Enabled tools: write_plan, edit_plan.')
    expect(settled.messages.at(-2)).toMatchObject({ role: 'system' })
    expect(settled.messages.at(-1)).toMatchObject({
      role: 'system',
      content: expect.stringContaining('Enabled tools: write_plan, edit_plan.'),
    })
  } finally {
    await f.dispose()
  }
})

test('entering plan mode can extend a finishing turn and leaving it does not', async () => {
  const f = await planningChat()
  try {
    const first = (await f.nextTurn())!
    const action = {
      ...f.action,
      runQuery: async (ref: Parameters<typeof getFunctionName>[0], args: never) => {
        switch (getFunctionName(ref)) {
          case 'sessions:_getMode':
            return getMode(f.ctx, sessionId)
          case 'streams:_getStopState':
            return 'active'
          case 'mcpOperations:_pending':
            return []
          case 'shellJobs:_pendingWaits':
          case 'chat:_changeSetForStream':
            return null
          default:
            return f.action.runQuery(ref as never, args)
        }
      },
      runMutation: async (ref: Parameters<typeof getFunctionName>[0], args: never) => {
        switch (getFunctionName(ref)) {
          case 'streams:_saveMeta':
            return true
          case 'streams:_recordStep':
            return _recordStep(f.ctx, args)
          case 'streams:_continue':
            return _continue(f.ctx, args)
          case 'streams:_complete':
            return _complete(f.ctx, args)
          default:
            return f.action.runMutation(ref as never, args)
        }
      },
    } as typeof f.action
    const output = f.rows('messageContents').find(row =>
      row.messageId === first.output._id
    )!
    output.parts = [{ type: 'text', text: 'Reply under the previous mode' }]
    await f.enable()
    expect(await stepModeChanged(action, first)).toBe(true)
    const finished = {
      shouldContinue: false,
      awaitingApproval: false,
      awaitingQuestions: false,
      awaitingTasks: false,
      awaitingYield: false,
      awaitingSleep: false,
      hasOutput: { value: true, duration: 1, toolErrors: [], warnings: [] },
      usage: { inputTokens: 1, outputTokens: 1, totalTokens: 2 },
      titleText: undefined,
    }
    const again = await finishProviderStep(
      action,
      f.execution,
      first.stream.command,
      first,
      finished,
    )
    expect(again).toBe(true)
    const next = (await f.repeat())!
    await expectPlanningRequest(next)
    expect(await stepModeChanged(action, next)).toBe(false)

    await f.disable()
    const afterExit = await finishProviderStep(
      action,
      f.execution,
      next.stream.command,
      next,
      finished,
    )
    expect(afterExit).toBe(false)
    expect(await f.db.get(f.execution.streamId)).toBeNull()
  } finally {
    await f.dispose()
  }
})

async function retry(
  f: Awaited<ReturnType<typeof planningChat>>,
  messageId: Id<'messages'>,
) {
  const streamId = (await retryMessage(f.ctx, { messageId }))!
  const row = (await f.db.get(streamId))!
  Object.assign(f.execution, { streamId, generation: row.generation })
  expect(await _claim(f.ctx, f.execution)).toBeTruthy()
  return (await f.repeat())!
}

test('stop and retry reads the current mode without pulling newer conversation into history', async () => {
  const f = await planningChat()
  try {
    const first = (await f.nextTurn('Original request'))!
    await f.enable()
    const output = f.rows('messageContents').find(row =>
      row.messageId === first.output._id
    )!
    output.parts = [{ type: 'text', text: 'Stopped response' }]
    await stopStream(f.ctx, { sessionId })
    await _finalizeStopped(f.ctx, { streamId: f.execution.streamId })
    const boundary = await f.nextTurn('A newer user message')
    expect(boundary).toBeTruthy()
    await stopStream(f.ctx, { sessionId })
    await _finalizeStopped(f.ctx, { streamId: f.execution.streamId })

    const retried = await retry(f, first.output._id)
    await expectPlanningRequest(retried)
    expect(await f.db.get(f.execution.streamId)).toMatchObject({
      command: { kind: 'retry', mode: 'plan', previousVersion: 1 },
    })
    expect(JSON.stringify(retried.messages)).toContain('Original request')
    expect(JSON.stringify(retried.messages)).not.toContain('A newer user message')

    const regenerated = f.rows('messageContents').find(row =>
      row._id === retried.stream.state.processingContentId
    )!
    regenerated.parts = [{ type: 'text', text: 'Plan mode response' }]
    await stopStream(f.ctx, { sessionId })
    await _finalizeStopped(f.ctx, { streamId: f.execution.streamId })
    await f.disable()
    const normal = await retry(f, first.output._id)
    expect(normal.toolRuntime!.wireDefinitions).toHaveLength(0)
    expect(JSON.stringify(normal.messages)).not.toContain(
      'Enabled tools: write_plan, edit_plan.',
    )
    expect(JSON.stringify(normal.messages)).not.toContain('Plan mode is now active')
  } finally {
    await f.dispose()
  }
})
