import type { Id } from '@cv/convex/_generated/dataModel'
import type { AuthMutationCtx } from '@cv/convex/functions'
import { editCategory, editItem, list, renameModels } from '@cv/convex/model/userCategories'
import { modelReference } from '@cv/core/model-reference'
import { expect, test } from 'bun:test'
import { makeCtx, MEMBER, OWNER, seedMembership, seedSession } from '~/tests/helpers/session-duplicate'

const agentId = 'agents_shared' as Id<'agents'>
const sessionId = 'session_1' as Id<'sessions'>

function fixture() {
  const { ctx, tables } = makeCtx()
  tables.userCategories = []
  tables.agents.push({ _id: agentId, ownerId: OWNER, name: 'Shared agent' })
  Object.assign(ctx.db, { normalizeId: (_table: string, value: string) => value })
  const owner = ctx as unknown as AuthMutationCtx
  const member = { ...owner, userId: MEMBER as Id<'users'> }
  return { owner, member, tables }
}

test('organizes agents privately and checks access to shared agents', async () => {
  const { owner, member, tables } = fixture()
  seedSession(tables)
  const item = { kind: 'agent', ref: agentId, sessionId } as const
  const pin = { action: 'pin', pinned: true } as const
  await expect(editItem(member, { item, edit: pin })).rejects.toThrow('Agent not found')
  seedMembership(tables, MEMBER)
  await expect(editItem(member, { item, edit: pin })).rejects.toThrow('Agent not found')
  tables.sessionAgents.push({ _id: 'link_1', sessionId, agentId })
  await editItem(member, { item, edit: pin })
  expect((await list(owner)).agent.items).toEqual([])
  expect((await list(member)).agent.items[0]?.pinnedAt).toBeNumber()

  await editCategory(owner, { kind: 'agent', edit: { action: 'create', name: 'Work' } })
  const id = (await list(owner)).agent.categories[0]!.id
  await expect(editItem(member, {
    item,
    edit: { action: 'assign', categoryId: id },
  })).rejects.toThrow('Category not found')
  expect(tables.userCategories).toHaveLength(2)
})

test('keeps pin and category edits independent in the same document', async () => {
  const { owner, tables } = fixture()
  const item = { kind: 'agent', ref: agentId } as const
  await editCategory(owner, { kind: 'agent', edit: { action: 'create', name: ' Work ' } })
  await expect(editCategory(owner, {
    kind: 'agent',
    edit: { action: 'create', name: 'work' },
  })).rejects.toThrow('already exists')
  const id = (await list(owner)).agent.categories[0]!.id
  await editItem(owner, { item, edit: { action: 'assign', categoryId: id } })
  await editItem(owner, { item, edit: { action: 'pin', pinned: true } })
  const pinnedAt = (await list(owner)).agent.items[0]?.pinnedAt
  await editItem(owner, { item, edit: { action: 'pin', pinned: true } })
  await editCategory(owner, {
    kind: 'agent',
    edit: { action: 'rename', id, name: 'Coding' },
  })
  expect((await list(owner)).agent).toEqual({
    categories: [{ id, name: 'Coding' }],
    items: [{ ref: agentId, categoryId: id, pinnedAt }],
  })
  await editCategory(owner, { kind: 'agent', edit: { action: 'remove', id } })
  expect((await list(owner)).agent.items[0]).toMatchObject({ ref: agentId, pinnedAt })
  expect((await list(owner)).agent.items[0]?.categoryId).toBeUndefined()
  expect(tables.userCategories).toHaveLength(1)

  tables.agents.length = 0
  await editCategory(owner, { kind: 'agent', edit: { action: 'create', name: 'Other' } })
  expect((await list(owner)).agent.items).toEqual([])
})

test('uses connection-qualified model IDs and preserves preferences through renames', async () => {
  const { owner, member, tables } = fixture()
  for (const id of ['one', 'two']) {
    tables.modelProviders.push({
      _id: id,
      ownerId: OWNER,
      key: 'openai',
      enabled: true,
      models: [{ id: 'same' }],
    })
  }
  const ref = modelReference('one', 'same')
  const other = modelReference('two', 'same')
  const renamed = modelReference('one', 'new')
  const item = { kind: 'model', ref } as const
  const pin = { action: 'pin', pinned: true } as const
  await expect(editItem(member, { item, edit: pin })).rejects.toThrow('Model not found')
  await editItem(owner, { item, edit: pin })
  await editItem(owner, { item: { ...item, ref: other }, edit: pin })
  await editCategory(owner, { kind: 'model', edit: { action: 'create', name: 'Coding' } })
  const id = (await list(owner)).model.categories[0]!.id
  await editItem(owner, { item, edit: { action: 'assign', categoryId: id } })
  await renameModels(owner, owner.userId, new Map([[ref, renamed]]))
  const items = (await list(owner)).model.items
  expect(items.find((entry) => entry.ref === renamed)?.categoryId).toBe(id)
  expect(items.find((entry) => entry.ref === other)?.pinnedAt).toBeNumber()
  expect(items.some((entry) => entry.ref === ref)).toBe(false)
})

test('creates and assigns a category for an owned disabled model together', async () => {
  const { owner, member, tables } = fixture()
  tables.modelProviders.push({
    _id: 'disabled',
    ownerId: OWNER,
    key: 'openai',
    enabled: false,
    models: [{ id: 'configured' }],
  })
  const ref = modelReference('disabled', 'configured')
  const item = { kind: 'model', ref } as const
  const edit = { action: 'createCategory', name: ' Work ' } as const
  await expect(editItem(member, { item, edit })).rejects.toThrow('Model not found')
  await expect(editItem(owner, {
    item: { ...item, ref: modelReference('disabled', 'missing') },
    edit,
  })).rejects.toThrow('Model not found')
  expect(tables.userCategories).toHaveLength(0)

  await editItem(owner, { item, edit: { action: 'pin', pinned: true } })
  await editItem(owner, { item, edit })
  const { categories, items } = (await list(owner)).model
  expect(categories).toEqual([{ id: expect.any(String), name: 'Work' }])
  expect(items).toEqual([{
    ref,
    categoryId: categories[0]!.id,
    pinnedAt: expect.any(Number),
  }])
  await expect(editItem(owner, { item, edit })).rejects.toThrow('already exists')
  expect((await list(owner)).model).toEqual({ categories, items })
})
