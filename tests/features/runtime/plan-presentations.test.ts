import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { deleteMessageParts } from '@cv/convex/model/chat/mutations'
import { patchSegmentParts } from '@cv/convex/model/messageContents'
import { readPresentation } from '@cv/convex/model/planPresentationParts'
import { applyToolChange, approveReview, editReview, getReview } from '@cv/convex/model/planPresentations'
import { setMode } from '@cv/convex/model/session/sessionSettings'
import type { PreparedStreamStep } from '@cv/convex/model/stream/engineSetup'
import { resumeToolBatch } from '@cv/convex/model/stream/engineToolBatch'
import { resolveParts } from '@cv/convex/model/stream/historyContent'
import { claimFreshTurn } from '@cv/convex/model/stream/lifecycleClaims'
import { _continue, _patchMessage, _recordStep } from '@cv/convex/model/stream/lifecycleProgress'
import { _complete } from '@cv/convex/model/stream/lifecycleTerminal'
import { _suspendStep } from '@cv/convex/model/stream/subagents'
import { assertToolAccess } from '@cv/convex/model/tool/liveAccess'
import { createEditPlanTool, createWritePlanTool } from '@cv/convex/model/tool/plan'
import type { StreamExecutionArgs } from '@cv/convex/validators/streams'
import { isPlanPresentationPart } from '@cv/core/utils/presented-plan'
import { expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { startExecSidecar } from '~/tests/helpers/exec-sidecar'
import { skillsDatabase } from '~/tests/helpers/skills-db'

const execution = { streamId: 'stream' as Id<'streams'>, generation: 1 }
const draft = '# Plan\n\n- Review the draft'
const updated = '# Plan\n\n- Verify the result'

function fixture() {
  const f = skillsDatabase()
  f.rows('users').push({ _id: 'owner', role: 'admin' })
  f.rows('sessions').push({
    _id: 'session',
    ownerId: 'owner',
    activeAgentId: 'agent',
    mode: 'plan',
  })
  f.rows('userSessions').push({
    _id: 'owner-member',
    sessionId: 'session',
    userId: 'owner',
    role: 'owner',
  })
  f.rows('agents').push({ _id: 'agent', tools: ['plan'], ownerId: 'owner' })
  f.rows('sessionAgents').push({ _id: 'link', sessionId: 'session', agentId: 'agent' })
  const parts = [
    { type: 'tool-exec', toolCallId: 'exec', state: 'output-available', output: 'Done' },
    {
      type: 'tool-write_plan',
      toolCallId: 'write',
      scriptId: 'exec',
      state: 'input-available',
    },
    {
      type: 'tool-edit_plan',
      toolCallId: 'edit',
      scriptId: 'exec',
      state: 'input-available',
    },
    { type: 'text', text: 'Ready to review.' },
  ]
  const turn = {
    _id: 'message',
    _creationTime: 1,
    sessionId: 'session',
    role: 'assistant',
    sender: { type: 'agent', id: 'agent' },
    status: 'processing',
    selectedVersion: 1,
    contextEligible: true,
  }
  const row = {
    _id: 'segment',
    sessionId: 'session',
    messageId: 'message',
    version: 1,
    segmentIndex: 0,
    parts,
  }
  f.rows('messages').push(turn)
  f.rows('messageContents').push(row)
  f.rows('streams').push({
    _id: 'stream',
    generation: 1,
    sessionId: 'session',
    invokedBy: 'owner',
    agentId: 'agent',
    command: { kind: 'invoke' },
    leaseExpiresAt: Date.now() + 60_000,
    state: {
      phase: 'streaming',
      processingMessageId: 'message',
      processingContentId: 'segment',
    },
  })
  const review = () => ({
    presentationId: f.rows('planPresentations')[0]!._id as Id<'planPresentations'>,
    revision: Number(f.rows('planPresentations')[0]!.revision),
  })
  async function finish() {
    await f.db.delete('stream')
    await f.db.patch('message', { status: 'done' })
  }
  return { ...f, row, review, finish, parts }
}

function execPart(toolCallId: string, code: string) {
  return { type: 'tool-exec', toolCallId, state: 'input-available', input: { code } }
}

async function batchRunner(f: ReturnType<typeof fixture>, args: StreamExecutionArgs) {
  type Reference = Parameters<typeof getFunctionName>[0]
  const action = {
    runQuery: async (ref: Reference) => {
      switch (getFunctionName(ref)) {
        case 'streams:_isActive':
          return true
        case 'streams:_execScriptDecisions':
          return []
        case 'chat:_changeSetForStream':
          return null
        default:
          throw new Error('Unexpected query ' + getFunctionName(ref))
      }
    },
    runMutation: async (ref: Reference, input: never) => {
      switch (getFunctionName(ref)) {
        case 'plans:_writePresentation':
        case 'plans:_editPresentation':
          return applyToolChange(f.ctx, input)
        case 'streams:_patchMessage':
          return _patchMessage(f.ctx, input)
        case 'streams:_suspendStep':
          return _suspendStep(f.ctx, input)
        case 'streams:_recordStep':
          return _recordStep(f.ctx, input)
        case 'streams:_continue':
          return _continue(f.ctx, input)
        case 'streams:_complete':
          return _complete(f.ctx, input)
        default:
          throw new Error('Unexpected mutation ' + getFunctionName(ref))
      }
    },
  } as unknown as ActionCtx
  const context = { ctx: action, sessionId: 'session' as Id<'sessions'>, execution: args }
  const tools = {
    write_plan: await createWritePlanTool(context),
    edit_plan: await createEditPlanTool(context),
  }
  const toolRuntime = {
    current: { names: Object.keys(tools) },
    tools,
    assertAccess: async () => {},
  }
  return async () =>
    resumeToolBatch(action, args, {
      stream: await f.db.get(args.streamId),
      output: { _id: f.row.messageId, parts: f.row.parts },
      messages: [],
      toolRuntime,
    } as unknown as PreparedStreamStep, Date.now() + 30_000)
}

test('a failed save continues the turn and a successful retry ends it after the whole exec batch settles', async () => {
  const server = await startExecSidecar()
  const previousUrl = process.env.SIDECAR_URL
  const previousSecret = process.env.SIDECAR_SECRET
  process.env.SIDECAR_URL = server.url
  process.env.SIDECAR_SECRET = server.secret
  try {
    const f = fixture()
    const run = await batchRunner(f, execution)
    await f.db.patch(f.row._id, {
      parts: [execPart('invalid', 'await tools.write_plan({ content: " " })')],
    })
    expect(await run()).toBe('reload')
    expect(f.row.parts[0]).toMatchObject({
      state: 'output-error',
      errorText: expect.stringContaining('The plan is empty'),
    })
    expect(f.rows('planPresentations')).toHaveLength(0)
    expect(await run()).toBe('ready')

    await f.db.patch(f.row._id, {
      parts: [...f.row.parts,
        execPart('save', `await tools.write_plan({ content: ${JSON.stringify(draft)} })`),
        execPart('revise', `await tools.edit_plan({ edits: [
          { oldText: 'Review the draft', newText: 'Verify the result' }
        ] })`),
      ],
    })
    expect(await run()).toBe('reload')
    expect(await getReview(f.ctx, f.review())).toMatchObject({
      content: draft, canApprove: false,
    })
    expect(await run()).toBe('stop')
    expect(f.rows('planPresentations')).toHaveLength(1)
    expect(await getReview(f.ctx, f.review())).toMatchObject({
      content: updated, revision: 2, canApprove: true,
    })
    for (const id of ['save', 'revise']) {
      expect(f.row.parts.find(part => part.toolCallId === id))
        .toMatchObject({ state: 'output-available', output: 'null' })
    }
    expect(await f.db.get('message')).toMatchObject({ status: 'done' })
    expect(await f.db.get('session')).toMatchObject({ mode: 'plan' })
    expect(f.rows('streams')).toHaveLength(0)
  } finally {
    if (previousUrl === undefined) delete process.env.SIDECAR_URL
    else process.env.SIDECAR_URL = previousUrl
    if (previousSecret === undefined) delete process.env.SIDECAR_SECRET
    else process.env.SIDECAR_SECRET = previousSecret
    await server.close()
  }
}, 30_000)

test('finishes a plan turn when resuming after the exec result was persisted', async () => {
  const f = fixture()
  await applyToolChange(f.ctx, { ...execution, content: draft, toolCallId: 'write' })
  const run = await batchRunner(f, execution)
  expect(await run()).toBe('stop')
  expect(await getReview(f.ctx, f.review())).toMatchObject({ canApprove: true })
})

test('a saved plan ends the turn with a queued handoff settled', async () => {
  const f = fixture()
  await applyToolChange(f.ctx, { ...execution, content: draft, toolCallId: 'write' })
  await f.db.patch(f.row._id, {
    parts: [...f.row.parts, {
      type: 'tool-yield',
      toolCallId: 'queued-yield',
      state: 'input-available',
      input: { name: 'Another agent' },
    }],
  })
  const run = await batchRunner(f, execution)
  expect(await run()).toBe('stop')
  expect(await getReview(f.ctx, f.review())).toMatchObject({ canApprove: true })
  expect(f.row.parts.at(-1)).toMatchObject({
    toolCallId: 'queued-yield',
    state: 'output-error',
    errorText: 'The plan is ready for user review.',
  })
})

test('exec writes and edits update one live snapshot, including after a stale stream patch', async () => {
  const f = fixture()
  const write = { ...execution, content: draft, toolCallId: 'write' }
  await applyToolChange(f.ctx, write)
  await patchSegmentParts(f.ctx, f.row.messageId as never, f.row as never, f.parts)
  const change = {
    ...execution,
    toolCallId: 'edit',
    edits: [{ oldText: 'Review the draft', newText: 'Verify the result' }],
  }
  await applyToolChange(f.ctx, change)
  await applyToolChange(f.ctx, change)
  await applyToolChange(f.ctx, write)
  expect(f.rows('planPresentations')).toHaveLength(1)
  expect(f.row.parts.map(part => part.type)).toEqual([
    'tool-exec',
    'tool-write_plan',
    'tool-edit_plan',
    'plan-presentation',
    'text',
  ])
  expect(await getReview(f.ctx, f.review())).toMatchObject({
    content: updated,
    revision: 2,
    current: true,
    canApprove: false,
  })
  expect(f.rows('plans')[0]?.content).toBe(updated)
})

test('rechecks plan mode, subagent identity, and exec provenance in the write mutation', async () => {
  const f = fixture()
  const write = { ...execution, content: draft, toolCallId: 'write' }
  f.rows('sessions').push({ _id: 'root', ownerId: 'owner', mode: 'plan' })
  await f.db.patch('session', { parent: { sessionId: 'root' } })
  await expect(applyToolChange(f.ctx, write)).rejects.toThrow('Only the main agent')
  await f.db.patch('session', { parent: undefined, mode: undefined })
  await expect(applyToolChange(f.ctx, write)).rejects.toThrow('in plan mode')
  await f.db.patch('session', { mode: 'plan' })
  await expect(applyToolChange(f.ctx, { ...write, toolCallId: 'exec' })).rejects.toThrow(
    'through exec',
  )
  await expect(applyToolChange(f.ctx, { ...execution, toolCallId: 'edit', edits: [] }))
    .rejects.toThrow('write_plan')
  expect(f.rows('plans')).toHaveLength(0)
})

test('only the persisted approval can resume a legacy mode tool', async () => {
  const f = fixture()
  await f.db.patch(f.row._id, {
    parts: [...f.row.parts, {
      type: 'tool-exit_plan_mode',
      toolCallId: 'legacy',
      state: 'approval-responded',
      approval: { id: 'review', approved: true },
    }],
  })
  const args = { ...execution, name: 'exit_plan_mode', manifest: { names: [] } }
  await expect(assertToolAccess(f.ctx, args)).rejects.toThrow('Tool is no longer enabled')
  expect(await assertToolAccess(f.ctx, { ...args, legacyCallId: 'legacy' })).toBe(true)
})

test('a later invocation creates a new review even when resuming the same message version', async () => {
  const f = fixture()
  await applyToolChange(f.ctx, { ...execution, content: draft, toolCallId: 'write' })
  const historical = f.review()
  const stream = { ...f.rows('streams')[0]!, _id: 'next-stream' }
  await f.finish()
  f.rows('streams').push(stream)
  await f.db.patch('message', { status: 'processing' })
  expect(await getReview(f.ctx, historical)).toMatchObject({
    content: draft,
    current: true,
    canApprove: false,
  })
  const run = await batchRunner(f, { ...execution, streamId: stream._id as Id<'streams'> })
  expect(await run()).toBe('ready')

  await f.db.patch(f.row._id, {
    parts: [
      ...f.row.parts,
      {
        type: 'tool-exec',
        toolCallId: 'next-exec',
        state: 'output-available',
        output: 'Done',
      },
      {
        type: 'tool-write_plan',
        toolCallId: 'next-write',
        scriptId: 'next-exec',
        state: 'input-available',
      },
    ],
  })
  await applyToolChange(f.ctx, {
    ...execution,
    streamId: stream._id as Id<'streams'>,
    content: updated,
    toolCallId: 'next-write',
  })
  expect(f.row.parts.filter(isPlanPresentationPart)).toHaveLength(2)
  expect(await getReview(f.ctx, historical)).toMatchObject({
    content: draft,
    current: false,
    canEdit: false,
  })
  const current = f.rows('planPresentations')[1]!
  expect(
    await getReview(f.ctx, { presentationId: current._id as Id<'planPresentations'> }),
  )
    .toMatchObject({ content: updated, current: true })
})

test('approve launches one new normal turn with the exact saved revision', async () => {
  const f = fixture()
  await applyToolChange(f.ctx, { ...execution, content: draft, toolCallId: 'write' })
  const original = f.review()
  await expect(approveReview(f.ctx, original)).rejects.toThrow(
    'Wait for the current turn',
  )
  await f.finish()
  await editReview(f.ctx, { ...original, content: updated })
  await expect(editReview(f.ctx, { ...original, content: draft })).rejects.toThrow(
    'has changed',
  )
  await expect(approveReview(f.ctx, original)).rejects.toThrow('has changed')
  const current = f.review()
  await f.db.patch('session', { activeAgentId: 'other-agent' })
  await expect(approveReview(f.ctx, current)).rejects.toThrow('presenting agent')
  expect(await getReview(f.ctx, current)).toMatchObject({
    current: true,
    canApprove: false,
  })
  await f.db.patch('session', { activeAgentId: 'agent' })
  await approveReview(f.ctx, current)
  await approveReview(f.ctx, current)
  expect(f.rows('sessions')[0]?.mode).toBeUndefined()
  expect(f.rows('plans')[0]).toMatchObject({ content: updated, status: 'approved' })
  expect(f.rows('streams')).toHaveLength(1)
  expect(f.scheduled).toHaveLength(1)
  const stream = f.rows('streams')[0]! as unknown as Doc<'streams'>
  const note = f.rows('messages').find(message =>
    message._id === stream.contextBoundaryMessageId
  )!
  expect(note).toMatchObject({ role: 'system', hidden: true, contextEligible: true })
  await f.db.patch(note._id, { _creationTime: 2 })
  const claimed = await claimFreshTurn(f.ctx, stream)
  expect(claimed).toMatchObject({
    agentId: 'agent',
    contextBoundaryMessageId: note._id,
    command: { kind: 'invoke' },
  })
  const parts = f.rows('messageContents').find(row => row.messageId === note?._id)?.parts
  const action = {
    runQuery: async (_query: unknown, { id }: { id: string }) =>
      readPresentation(f.ctx, id),
  }
  await f.db.delete(stream._id)
  await deleteMessageParts(f.ctx, {
    messageId: f.row.messageId as Id<'messages'>,
    addresses: [{
      segmentIndex: 0,
      partIndex: f.row.parts.findIndex(isPlanPresentationPart),
    }],
  })
  expect(f.rows('planPresentations')).toHaveLength(1)
  const modelParts = await resolveParts(action as never, parts as unknown[], 'system', {
    toolMediaActive: true,
  } as never)
  expect(modelParts).toContainEqual({
    type: 'text',
    text: `<plan status="approved">\n${updated}\n</plan>`,
  })
  expect(JSON.stringify(modelParts)).toContain('Proceed with implementation.')
})

test('leaving plan mode manually dismisses the review without starting another turn', async () => {
  const f = fixture()
  await applyToolChange(f.ctx, { ...execution, content: draft, toolCallId: 'write' })
  await f.finish()
  const saved = f.review()
  await setMode(f.ctx, { mode: 'normal', sessionId: 'session' as Id<'sessions'> })
  await expect(approveReview(f.ctx, saved)).rejects.toThrow('no longer awaiting review')
  await setMode(f.ctx, { mode: 'plan', sessionId: 'session' as Id<'sessions'> })
  expect(await getReview(f.ctx, saved)).toMatchObject({ current: false, content: draft })
  expect(f.rows('streams')).toHaveLength(0)
  expect(f.scheduled).toHaveLength(0)
})

test('deleting a historical plan removes its history part and preserves the exec output', async () => {
  const f = fixture()
  await applyToolChange(f.ctx, { ...execution, content: draft, toolCallId: 'write' })
  await f.finish()
  const partIndex = f.row.parts.findIndex(isPlanPresentationPart)
  const selection = {
    messageId: f.row.messageId as never,
    addresses: [{ segmentIndex: 0, partIndex }],
  }
  await expect(deleteMessageParts(f.ctx, selection)).rejects.toThrow(
    'still awaiting review',
  )
  await f.db.patch(f.rows('plans')[0]!._id, { currentPresentationId: undefined })
  const action = {
    runQuery: async (_query: unknown, { id }: { id: string }) =>
      readPresentation(f.ctx, id),
  }
  async function history() {
    return resolveParts(action as never, f.row.parts, 'assistant',
      { toolMediaActive: true } as never)
  }
  expect(await history()).toContainEqual({
    type: 'text',
    text: `<plan status="draft">\n${draft}\n</plan>`,
  })
  await deleteMessageParts(f.ctx, selection)
  expect(f.rows('planPresentations')).toHaveLength(0)
  expect(JSON.stringify(await history())).not.toContain('<plan')
  expect(f.row.parts[0]).toMatchObject({ type: 'tool-exec', output: 'Done' })
  expect(f.rows('plans')[0]?.content).toBe(draft)
})
