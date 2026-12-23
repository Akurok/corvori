import { addMemory, memoryItems, stageMemory } from '@/components/chat/entities/agent/memory-draft'
import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import { applyChanges } from '@cv/convex/model/memory/records'
import { expect, test } from 'bun:test'
import { skillsDatabase } from '../../helpers/skills-db'
import { readyIndex } from './fixture'

const agentId = 'agent' as Id<'agents'>
const tea: Doc<'agentMemories'> = {
  _id: 'tea' as Id<'agentMemories'>,
  _creationTime: 0,
  agentId,
  revision: 3,
  text: 'Tea',
  updatedAt: 0,
}

test('reverting edits or removing new notes leaves a clean draft', () => {
  const [row] = memoryItems([tea], {}, '')
  const draft = stageMemory({}, row, 'Coffee')
  const [edited] = memoryItems([tea], draft, '')
  expect(stageMemory(draft, edited, ' Tea ')).toEqual({})

  const added = addMemory({}, ' Green tea ')
  const [newRow] = memoryItems([], added, '')
  const updated = stageMemory(added, newRow, 'Black tea')
  expect(Object.values(updated)).toEqual([{ kind: 'add', text: 'Black tea' }])
  expect(stageMemory(updated, newRow, null)).toEqual({})
})

test('search previews pending edits once and hides deleted rows across views', () => {
  const [row] = memoryItems([tea], {}, '')
  const draft = addMemory(stageMemory({}, row, 'Coffee'), 'Cake')
  expect(memoryItems([], draft, 'COFF')).toMatchObject([{ value: { text: 'Coffee' } }])
  expect(memoryItems([tea], draft, 'Tea')).toEqual([])
  expect(memoryItems([tea], draft, '')).toHaveLength(2)
  const semantic = memoryItems([tea], draft)
  expect(semantic).toMatchObject([{ value: { text: 'Coffee' } }])
  expect(memoryItems([tea], stageMemory(draft, semantic[0], null))).toEqual([])
})

test('draft saves require ownership and preserve the original revision across live updates', async () => {
  const db = skillsDatabase()
  readyIndex(db)
  const { ctx, rows } = db
  const [row] = memoryItems([tea], {}, '')
  const draft = stageMemory({}, row, 'Coffee')
  const fresh = { ...tea, revision: 4, text: 'Water' }
  const [edited] = memoryItems([fresh], draft, '')
  const changes = Object.values(stageMemory(draft, edited, null))
  rows('agentMemories').push(fresh)
  rows('agents').push({ _id: agentId, ownerId: 'other' })
  await expect(applyChanges(ctx, { agentId, changes })).rejects.toThrow('Not found')
  rows('agents')[0].ownerId = ctx.userId
  await expect(applyChanges(ctx, { agentId, changes })).rejects.toThrow('changed')
  expect(rows('agentMemories')).toEqual([fresh])

  await applyChanges(ctx, {
    agentId,
    changes: [
      { kind: 'edit', id: tea._id, revision: 4, text: 'Juice' },
      { kind: 'add', text: 'Cake' },
    ],
  })
  expect(rows('agentMemories').map(m => m.text)).toEqual(['Juice', 'Cake'])
  expect(rows('memoryVectors').map(v => v.revision)).toEqual([5, 1])
})
