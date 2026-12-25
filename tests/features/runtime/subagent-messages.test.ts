import type { Id } from '@cv/convex/_generated/dataModel'
import { isSubagentReportPart } from '@cv/convex/lib/subagent'
import { approveTool } from '@cv/convex/model/chat/approvals'
import { autoCompact } from '@cv/convex/model/chat/scheduling'
import { sendMessage } from '@cv/convex/model/chat/send'
import { create, update as updatePage } from '@cv/convex/model/documents/pages'
import { getAccess } from '@cv/convex/model/session/memberships'
import { update } from '@cv/convex/model/session/sessionSettings'
import { remove } from '@cv/convex/model/session/sessionTeardown'
import { _claim } from '@cv/convex/model/stream/lifecycleClaims'
import { _continue } from '@cv/convex/model/stream/lifecycleProgress'
import { _complete, _fail } from '@cv/convex/model/stream/lifecycleTerminal'
import { _suspendStep } from '@cv/convex/model/stream/subagents'
import { startScriptTask } from '@cv/convex/model/stream/subagentTasks'
import { expect, test } from 'bun:test'
import { skillsDatabase } from '~/tests/helpers/skills-db'
import { explorer, owner, parentAgent, taskPart } from '~/tests/helpers/subagent-lifecycle'

const parent = 'parent' as Id<'sessions'>
const task = 'Find config'

function instruction(name = task, message = 'Check auth') {
  return taskPart({
    type: 'tool-send_message',
    toolCallId: 'send',
    input: { task: name, message },
  })
}

async function fixture() {
  const { ctx, rows, db } = skillsDatabase()
  let clock = 1
  const insert = db.insert
  db.insert = (table, fields) => insert(table, { _creationTime: clock++, ...fields })
  Object.assign(ctx, { userId: owner })
  Object.assign(ctx.scheduler, { cancel: async () => {} })
  rows('sessions').push({
    _id: parent,
    title: 'Main',
    ownerId: owner,
    activeAgentId: parentAgent._id,
  })
  rows('agents').push({ ...parentAgent }, explorer)
  rows('sessionAgents').push({ _id: 'link', sessionId: parent, agentId: parentAgent._id })
  rows('userSessions').push({
    _id: 'member',
    sessionId: parent,
    userId: owner,
    role: 'owner',
  })
  await sendMessage(ctx, { sessionId: parent, content: 'Start' })

  const active = (id: string) => rows('streams').find(row => row.sessionId === id)
  const reports = () =>
    rows('messageContents').flatMap(row => row.parts)
      .filter(isSubagentReportPart)
  async function claim(id: string) {
    const row = active(id)!
    const execution = {
      streamId: row._id as Id<'streams'>,
      generation: Number(row.generation),
    }
    const stream = (await _claim(ctx, execution))!
    const content = stream.state.processingContentId!
    return {
      execution,
      set: (parts: unknown[]) => ctx.db.patch(content, { parts }),
      parts: async () => (await ctx.db.get(content))!.parts,
      finish: async (text: string) => {
        await ctx.db.patch(content, { parts: [{ type: 'text', text }] })
        await _complete(ctx, execution)
      },
    }
  }
  const main = await claim(parent)
  async function dispatch(...parts: unknown[]) {
    await main.set(parts)
    await _suspendStep(ctx, main.execution)
    return main.parts()
  }
  return { ctx, rows, main, claim, dispatch, active, reports }
}

test('document follow-ups require continuing access to every target', async () => {
  const f = await fixture()
  f.rows('agents')[0].tools = ['task', 'search_documents']
  const first = await create(f.ctx, 'Notes')
  const second = await create(f.ctx, 'Appendix')
  const input = {
    ...taskPart().input,
    agent_name: 'document',
    document_ids: [first, second],
  }
  const [started] = await f.dispatch(taskPart({ input }))
  expect(started.state).toBe('output-available')
  const id = started.subagentSessionId
  expect(await getAccess(f.ctx, id, f.ctx.userId)).toBeTruthy()
  expect((await f.dispatch(instruction()))[0].state).toBe('output-available')

  await updatePage(f.ctx, { documentId: second, archived: true })
  expect(await getAccess(f.ctx, id, f.ctx.userId)).toBeNull()
  expect((await f.dispatch(instruction()))[0].state).toBe('output-error')
  expect(await getAccess(f.ctx, parent, f.ctx.userId)).toBeTruthy()
  await remove(f.ctx, { sessionId: parent })
  expect(await f.ctx.db.get(id)).toBeNull()
})

test('assigns permanent sibling names and rejects missing or blank names', async () => {
  const f = await fixture()
  f.rows('sessions').push(
    { _id: 'old', title: task + ' (2)', parent: { sessionId: parent } },
    { _id: 'other', title: task, parent: { sessionId: 'elsewhere' } },
  )
  const parts = await f.dispatch(taskPart(), taskPart({ toolCallId: 'second' }))
  expect(parts.map(part => part.subagentTitle)).toEqual([task, task + ' (3)'])
  expect(parts[1].output).toContain(task + ' (3)')
  expect(parts[1].output).not.toContain(parts[1].subagentSessionId)
  const sessionId = parts[0].subagentSessionId
  await expect(update(f.ctx, { sessionId, title: 'Other' })).rejects.toThrow(
    'cannot be changed',
  )
  await update(f.ctx, { sessionId: parent, title: 'Updated' })
  expect((await f.ctx.db.get(parent))?.title).toBe('Updated')
  for (const title of [undefined, '  ']) {
    const input = { ...taskPart().input, title }
    expect((await f.dispatch(taskPart({ input })))[0].state).toBe('output-error')
  }
})

test('late steering defers the report, local turns stay local, and the parent can resume by name', async () => {
  const f = await fixture()
  const parts = await f.dispatch(taskPart(), taskPart({ toolCallId: 'second' }))
  const id = parts[1].subagentSessionId
  const name = task + ' (2)'
  const child = await f.claim(id)
  await child.set([{
    type: 'tool-shell',
    toolCallId: 'call',
    state: 'approval-requested',
    input: { cmd: 'pwd' },
    approval: { id: 'check' },
  }])
  expect(await _suspendStep(f.ctx, child.execution)).toBe('suspended')
  expect((await f.dispatch(instruction(name)))[0].state).toBe('output-available')
  expect(f.active(id)?.state).toMatchObject({ phase: 'awaiting_approval' })
  await approveTool(f.ctx, {
    sessionId: parent,
    childSessionId: id,
    toolCallId: 'call',
    approvalId: 'check',
    approved: true,
  })
  const approved = await f.claim(id)
  expect(await approved.parts()).toMatchObject([{ state: 'approval-responded' }])
  const last = await sendMessage(f.ctx, { sessionId: id, content: 'And the tests' })
  await approved.finish('Too early')
  expect(f.reports()).toHaveLength(0)
  const reply = await f.claim(id)
  expect(f.active(id)).toMatchObject({
    reportToParent: true,
    changeGroupId: f.main.execution.streamId,
    contextBoundaryMessageId: last,
  })
  await reply.finish('Final answer')
  expect(f.reports()).toMatchObject([{ title: name, text: 'Final answer' }])

  await sendMessage(f.ctx, { sessionId: id, content: 'Local' })
  expect(f.active(id)?.changeGroupId).toBeUndefined()
  await (await f.claim(id)).finish('Local reply')
  expect(f.reports()).toHaveLength(1)

  const send = instruction(name, '/compact')
  await f.dispatch(send, { ...send, toolCallId: 'again' })
  await _suspendStep(f.ctx, f.main.execution)
  expect(f.rows('streams').filter(row => row.sessionId === id)).toHaveLength(1)
  const texts = f.rows('messageContents').flatMap(row => row.parts)
  expect(texts.filter(part =>
    typeof part === 'object' && part
    && 'text' in part && part.text === '/compact'
  )).toHaveLength(2)
  await (await f.claim(id)).finish('Resumed')
  expect(f.reports()).toMatchObject([
    { text: 'Final answer' },
    { title: name, text: 'Resumed' },
  ])
})

test('a scripted instruction steers a local turn once and restores reporting', async () => {
  const f = await fixture()
  const [launch] = await f.dispatch(taskPart())
  const id = launch.subagentSessionId
  await (await f.claim(id)).finish('Done')
  await sendMessage(f.ctx, { sessionId: id, content: 'Local' })
  const local = await f.claim(id)
  const call = { ...instruction(), scriptId: 'outer', scriptTaskPending: true }
  await f.main.set([call])
  const args = { ...f.main.execution, toolCallId: 'send' }
  const first = await startScriptTask(f.ctx, args)
  expect(first).toMatchObject({ state: 'output-available' })
  const count = f.rows('messages').length
  expect(await startScriptTask(f.ctx, args)).toEqual(first)
  expect(f.rows('messages')).toHaveLength(count)
  expect(f.active(id)?._id).toBe(local.execution.streamId)
  expect(f.active(id)?.reportToParent).toBe(true)
  await local.set([{ type: 'text', text: 'Partial' }])
  await _continue(f.ctx, local.execution)
  const updated = await f.ctx.db.get(local.execution.streamId)
  const content = updated!.state.processingContentId!
  expect((await f.ctx.db.get(content))?.parts).toEqual([])
  await f.ctx.db.patch(content, { parts: [{ type: 'text', text: 'Updated' }] })
  await _complete(f.ctx, local.execution)
  expect(f.active(id)).toBeUndefined()
  expect(f.reports()).toMatchObject([{ text: 'Done' }, { text: 'Updated' }])
})

test('only delegated work wakes an idle parent', async () => {
  const f = await fixture()
  const [launch] = await f.dispatch(taskPart())
  const sessionId = launch.subagentSessionId
  await f.main.finish('Waiting')
  expect(f.active(parent)).toBeUndefined()
  await (await f.claim(sessionId)).finish('Report')
  await (await f.claim(parent)).finish('Thanks')
  await sendMessage(f.ctx, { sessionId, content: 'Local' })
  await (await f.claim(sessionId)).finish('Local reply')
  expect(f.active(parent)).toBeUndefined()
  expect(f.reports()).toMatchObject([{ text: 'Report' }])
})

test('a summary never wakes the parent or replaces a delegated answer', async () => {
  const f = await fixture()
  const [launch] = await f.dispatch(taskPart())
  const sessionId = launch.subagentSessionId
  const child = await f.claim(sessionId)
  await autoCompact(f.ctx, { sessionId })
  await sendMessage(f.ctx, { sessionId, content: 'One more detail' })
  await child.finish('Partial')
  expect(f.active(sessionId)?.command).toMatchObject({ kind: 'compact' })
  await (await f.claim(sessionId)).finish('Summary')
  expect(f.reports()).toHaveLength(0)
  const reply = await f.claim(sessionId)
  await autoCompact(f.ctx, { sessionId })
  await reply.finish('Complete')
  expect(f.reports()).toMatchObject([{ text: 'Complete' }])
  await (await f.claim(sessionId)).finish('Maintenance')
  expect(f.reports()).toHaveLength(1)
  expect(f.active(sessionId)).toBeUndefined()
})

test('unavailable, foreign and disabled tasks accept no messages', async () => {
  const f = await fixture()
  const [launch] = await f.dispatch(taskPart())
  const id = launch.subagentSessionId
  f.rows('sessions').push({
    _id: 'foreign',
    title: 'Remote',
    parent: { sessionId: 'other' },
  })
  const count = f.rows('messages').length
  expect((await f.dispatch(instruction('Remote')))[0].state).toBe('output-error')
  expect((await f.dispatch(instruction(task, '  ')))[0].state).toBe('output-error')
  expect(f.rows('messages')).toHaveLength(count)
  await (await f.claim(id)).finish('Done')
  await sendMessage(f.ctx, { sessionId: id, content: 'Local' })
  const local = await f.claim(id)
  await _fail(f.ctx, { ...local.execution, message: 'Local failure' })
  expect(f.reports()).toHaveLength(1)
  const total = f.rows('messages').length
  await f.ctx.db.patch(id, { settings: { disabled: true } })
  expect((await f.dispatch(instruction()))[0].state).toBe('output-error')
  await f.ctx.db.patch(id, { settings: {} })
  f.rows('agents')[0].tools = []
  expect((await f.dispatch(instruction()))[0].state).toBe('output-error')
  expect(f.rows('messages')).toHaveLength(total)
})
