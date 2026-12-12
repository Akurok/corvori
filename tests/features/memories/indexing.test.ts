import type { Id } from '@cv/convex/_generated/dataModel'
import { semanticRecords } from '@cv/convex/model/memory/candidates'
import { cancelModel, disableModel, modelStatus, progress, retryModel, startModel, step } from '@cv/convex/model/memory/operations'
import { changeMemory } from '@cv/convex/model/memory/records'
import { cleanGeneration, installVector, retryIndex, settings, workItem } from '@cv/convex/model/memory/vectors'
import { memoryModels, type ModelId } from '@cv/core/memory-model'
import { expect, test } from 'bun:test'
import { skillsDatabase } from '../../helpers/skills-db'
import { readyIndex } from './fixture'

const agent = 'alice' as Id<'agents'>
const other = 'bob' as Id<'agents'>
const vector = (model: ModelId) => Array(memoryModels[model].dimensions).fill(0.01)

function fixture() {
  const db = skillsDatabase()
  const { ctx } = db
  async function operation() {
    const op = (await settings(ctx))?.operation
    if (!op) throw new Error('Expected an operation')
    return op
  }
  async function begin(model: ModelId, download = true) {
    await startModel(ctx, { model, download })
    const { id, step } = await operation()
    await progress(ctx, { id, step, ready: true })
    return operation()
  }
  async function finish() {
    const op = await operation()
    const rows = db.rows('memoryVectors').filter(row =>
      row.generation === op.target.generation && row.pending
    )
    for (const row of rows) {
      const id = row._id as Id<'memoryVectors'>
      await installVector(ctx, {
        id,
        operation: op.id,
        embedding: vector(op.target.model),
      })
    }
    await step(ctx, op)
    return modelStatus(ctx)
  }
  return { ...db, operation, begin, finish }
}

test('disabled installs store text without retries and reconcile only missing vectors', async () => {
  const { ctx, scheduled, rows, begin, finish } = fixture()
  await changeMemory(ctx, agent, { kind: 'add', text: 'Tea' })
  const { id: edit } = await changeMemory(ctx, agent, { kind: 'add', text: 'Rome' })
  expect(scheduled).toHaveLength(0)
  expect(rows('memoryVectors')).toHaveLength(0)
  const first = await begin('granite')
  await step(ctx, first)
  expect((await modelStatus(ctx)).active).toBeNull()
  expect((await finish()).active).toEqual(first.target)
  const preserved = rows('memoryVectors')[0]._id
  await disableModel(ctx)
  const count = scheduled.length
  await changeMemory(ctx, agent, { kind: 'edit', id: edit, revision: 1, text: 'Milan' })
  expect(scheduled).toHaveLength(count)
  const next = await begin('granite', false)
  expect(next.target).toEqual(first.target)
  await step(ctx, next)
  expect(rows('memoryVectors').filter(row => row.pending)).toHaveLength(1)
  await finish()
  expect(rows('memoryVectors')[0]._id).toBe(preserved)
})

test('switch catches concurrent edits and deletions before activation and isolates agents', async () => {
  const f = fixture()
  const { ctx, begin, finish, rows } = f
  const old = readyIndex(f)
  const { id } = await changeMemory(ctx, agent, { kind: 'add', text: 'Tea' })
  const { id: removed } = await changeMemory(ctx, other, { kind: 'add', text: 'Private' })
  const original = rows('memoryVectors')[0]._id as Id<'memoryVectors'>
  await installVector(ctx, { id: original, embedding: vector('granite') })
  const op = await begin('harrier')
  await step(ctx, op)
  expect((await modelStatus(ctx)).active).toEqual(old)
  const target = rows('memoryVectors').find(r => r.generation === op.id)!._id as Id<
    'memoryVectors'
  >
  await changeMemory(ctx, agent, { kind: 'edit', id, revision: 1, text: 'Coffee' })
  await changeMemory(ctx, other, { kind: 'delete', id: removed, revision: 1 })
  await changeMemory(ctx, other, { kind: 'add', text: 'Other' })
  expect(await workItem(ctx, target, op.id)).toBeUndefined()
  await step(ctx, await f.operation())
  expect((await modelStatus(ctx)).active).toEqual(old)
  expect((await finish()).active).toEqual(op.target)
  const hits = rows('memoryVectors').map(row => row._id as Id<'memoryVectors'>)
  expect((await semanticRecords(ctx, agent, hits)).map(r => r.text)).toEqual(['Coffee'])
  await cleanGeneration(ctx, old)
  await cleanGeneration(ctx, op.target)
  expect(rows('memoryVectors').map(r => r.scope).sort()).toEqual([
    'alice:' + op.id,
    'bob:' + op.id,
  ])
})

test('interruption, cancellation and stale completions cannot replace the active model', async () => {
  const f = fixture()
  const { ctx, operation, begin } = f
  const old = readyIndex(f)
  await startModel(ctx, { model: 'harrier', download: true })
  const first = await operation()
  await step(ctx, first)
  const stale = await operation()
  await step(ctx, stale)
  await progress(ctx, { ...stale, ready: true })
  expect((await operation()).phase).toBe('install')
  const latest = await operation()
  await progress(ctx, { ...latest, error: 'Invalid checksum' })
  expect((await modelStatus(ctx)).active).toEqual(old)
  expect((await modelStatus({ ...ctx, role: 'user' })).failure).toBeUndefined()
  await expect(retryModel(ctx, { id: latest.id, download: false })).rejects.toThrow(
    'Confirm',
  )
  await retryModel(ctx, latest)
  const retry = await operation()
  await cancelModel(ctx, retry)
  const next = await begin('harrier')
  await progress(ctx, { ...retry, ready: true })
  expect(await operation()).toEqual(next)
  await disableModel(ctx)
  await step(ctx, next)
  expect((await modelStatus(ctx)).active).toBeNull()
})

test('an interrupted update retries only while its vector is still needed', async () => {
  const f = fixture()
  readyIndex(f)
  const { ctx, rows, scheduled } = f
  await changeMemory(ctx, agent, { kind: 'add', text: 'My city is Rome.' })
  const id = rows('memoryVectors')[0]._id as Id<'memoryVectors'>
  const count = scheduled.length
  await retryIndex(ctx, { id })
  expect(scheduled.length).toBeGreaterThan(count)
  await disableModel(ctx)
  const stopped = scheduled.length
  await retryIndex(ctx, { id })
  expect(scheduled).toHaveLength(stopped)
  expect(await installVector(ctx, { id, embedding: vector('granite') })).toBe(false)
})

test('model installation requires admin, download consent and exclusive ownership', async () => {
  const { ctx } = fixture()
  const request = { model: 'granite' as const, download: true }
  await expect(startModel({ ...ctx, role: 'user' }, request)).rejects.toThrow('Forbidden')
  await expect(startModel(ctx, { ...request, download: false })).rejects.toThrow(
    'Confirm',
  )
  await startModel(ctx, request)
  await expect(startModel(ctx, request)).rejects.toThrow('progress')
})
