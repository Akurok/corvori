import type { Id } from '@cv/convex/_generated/dataModel'
import { saveRecall, searchAgent, toolChange } from '@cv/convex/model/memory/access'
import { recallExcerpts, semanticMatches } from '@cv/convex/model/memory/ranking'
import { changeMemory, installVector } from '@cv/convex/model/memory/records'
import { mergeSegmentMetadata } from '@cv/convex/model/messageContents'
import { MEMORY_VECTOR_DIMENSIONS } from '@cv/core/memory-model'
import { expect, test } from 'bun:test'
import { skillsDatabase } from '../../helpers/skills-db'

const agent = 'agent-1' as Id<'agents'>
const neighbor = 'agent-2' as Id<'agents'>
const execution = {
  streamId: 'stream' as Id<'streams'>,
  generation: 1,
  messageId: 'message' as Id<'messages'>,
}

function fixture() {
  const db = skillsDatabase()
  db.rows('agents').push({
    _id: agent,
    memoriesEnabled: true,
    tools: ['update_memory'],
  })
  db.rows('streams').push({
    _id: execution.streamId,
    agentId: agent,
    generation: 1,
    state: {
      phase: 'streaming',
      processingMessageId: 'message',
      processingContentId: 'segment',
    },
  })
  db.rows('messages').push({ _id: 'message' })
  db.rows('messageContents').push({
    _id: 'segment',
    segmentIndex: 0,
    version: 1,
    messageId: 'message',
  })
  return db
}

test('only the current record revision can install a vector or change a memory', async () => {
  const { ctx, rows } = fixture()
  const id = await changeMemory(ctx, agent, { kind: 'add', text: 'Tea' })
  const embedding = Array(MEMORY_VECTOR_DIMENSIONS).fill(0.01)
  await installVector(ctx, { id, revision: 1, embedding })
  await expect(changeMemory(ctx, neighbor, { kind: 'delete', id, revision: 1 }))
    .rejects.toThrow('not found')
  await changeMemory(ctx, agent, {
    kind: 'edit',
    id,
    text: 'Coffee',
    revision: 1,
  })
  await expect(changeMemory(ctx, agent, { kind: 'delete', id, revision: 1 }))
    .rejects.toThrow('changed')
  await installVector(ctx, { id, revision: 1, embedding })
  expect(rows('memoryVectors')).toHaveLength(0)
  await installVector(ctx, { id, revision: 2, embedding })
  await changeMemory(ctx, agent, { kind: 'delete', id, revision: 2 })
  await installVector(ctx, { id, revision: 2, embedding })
  expect(rows('memoryVectors')).toHaveLength(0)
  expect(rows('agentMemories')).toHaveLength(0)
})

test('memory tools honor their own selections with automatic recall off', async () => {
  const { ctx, rows, db } = fixture()
  await db.patch(agent, { memoriesEnabled: false })
  const change = { kind: 'add', text: 'Avoid dairy' } as const
  await expect(searchAgent(ctx, execution)).rejects.toThrow('disabled')
  const id = await toolChange(ctx, execution, 'call', change)
  rows('messageContents').push({
    _id: 'next-segment',
    segmentIndex: 1,
    version: 1,
    messageId: execution.messageId,
  })
  await db.patch(execution.streamId, {
    state: {
      phase: 'streaming',
      processingMessageId: execution.messageId,
      processingContentId: 'next-segment',
    },
  })
  expect(await toolChange(ctx, execution, 'call', change)).toBe(id)
  expect(rows('agentMemories')).toHaveLength(1)
  await db.patch(agent, { tools: ['search_memories'] })
  expect(await searchAgent(ctx, execution)).toBe(agent)
  await expect(toolChange(ctx, execution, 'other-call', change)).rejects
    .toThrow('disabled')
  await expect(toolChange(ctx, { ...execution, generation: 2 }, 'call', change))
    .rejects.toThrow('active')
})

test('a reply freezes only current excerpts from its own bank, including an empty recall', async () => {
  const { ctx, db } = fixture()
  await db.patch(agent, { tools: [] })
  const id = await changeMemory(ctx, agent, { kind: 'add', text: 'First' })
  const other = await changeMemory(ctx, neighbor, {
    kind: 'add',
    text: 'Second',
  })
  const hit = { id, text: 'First', revision: 1 }
  const picked = await saveRecall(ctx, execution, [hit, { ...hit, id: other }])
  expect(picked).toEqual([hit])
  const rolledOver = {
    ...execution,
    messageId: 'other-output' as Id<'messages'>,
  }
  expect(await saveRecall(ctx, rolledOver, [hit])).toEqual([])
  await changeMemory(ctx, agent, { kind: 'edit', id, revision: 1, text: 'New' })
  expect(await saveRecall(ctx, execution, [])).toEqual(picked)
  const segment = await ctx.db.get('segment' as Id<'messageContents'>)
  expect(mergeSegmentMetadata([segment!, {}])).toMatchObject({
    recalledMemories: picked,
    replayRecalledMemories: true,
  })
  await db.patch('message', { metadata: undefined })
  expect(await saveRecall(ctx, execution, [hit])).toEqual([])
  expect(await saveRecall(ctx, execution, [{ id, revision: 2, text: 'New' }]))
    .toEqual([])
})

test('automatic recall can be empty and bounds the context passed to the model', () => {
  expect(semanticMatches([{ _score: 0.15 }])).toEqual([])
  expect(semanticMatches([{ _score: 0.23 }, { _score: 0.16 }])).toEqual([
    { _score: 0.23 },
  ])
  expect(semanticMatches([{ _score: 0.62 }, { _score: 0.56 }, { _score: 0.48 }]))
    .toEqual([{ _score: 0.62 }, { _score: 0.56 }])
  const records = Array.from({ length: 5 }, (_, i) => ({
    id: String(i) as Id<'agentMemories'>,
    text: 'x'.repeat(800),
    revision: 1,
  }))
  const excerpts = recallExcerpts(records)
  expect(excerpts.map(hit => hit.text.length)).toEqual([800, 800, 400])
})
