import type { Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { commit, head } from '@cv/convex/model/documents/content'
import { manuscriptText } from '@cv/convex/model/documents/manuscriptText'
import { create, invite, join, removeMember, update } from '@cv/convex/model/documents/pages'
import { blockTokens, chunkReader, fit } from '@cv/convex/model/documents/writingBlocks'
import { buildWritingPrompt } from '@cv/convex/model/documents/writingPrompt'
import { assertSources, saveReferences, writingChunk, writingPlan } from '@cv/convex/model/documents/writingSources'
import { rollover } from '@cv/convex/model/documents/writingWindow'
import type { ChunkArgs, Generation } from '@cv/convex/validators/documents'
import { paragraph } from '@cv/core/documents'
import { expect, test } from 'bun:test'
import { skillsDatabase } from '~/tests/helpers/skills-db'

test('inherits pinned sources and siblings in page order and reauthorizes on sharing changes', async () => {
  const { ctx } = skillsDatabase()
  const book = await create(ctx, 'Book')
  const pin = await create(ctx, 'Cast', book)
  const privatePage = await create(ctx, 'Separate notes')
  const chapter = await create(ctx, 'One', book)
  const active = await create(ctx, 'Two', book)
  await create(ctx, 'Three', book)
  const current = await head(ctx, active)
  const uid = (await ctx.db.get(current.chunks[0].indexId))!.ids[0]
  const config = {
    documentId: book,
    inherit: true,
    pins: [pin, privatePage],
    previous: true,
  }
  await saveReferences(ctx, config)
  const get = () =>
    writingPlan(ctx, {
      userId: ctx.userId,
      documentId: active,
      revision: 0,
      from: uid,
      to: uid,
    })
  const initial = await get()
  expect(initial.chapters.map(p => p.id)).toEqual([chapter])
  expect(initial.references.map(p => p.id)).toEqual([pin, privatePage])
  const guest = { ...ctx, userId: 'guest' as Id<'users'> }
  await join(guest, (await invite(ctx, book, false))!)
  await expect(saveReferences(guest, config)).rejects.toThrow()
  const shared = await get()
  expect(shared.unavailable).toBe(true)
  expect(JSON.stringify(shared)).not.toContain(privatePage)
  await expect(assertSources(ctx, active, ctx.userId, [privatePage])).rejects.toThrow()
  await update(ctx, { documentId: pin, archived: true })
  expect((await get()).references).toEqual([])
  await removeMember(ctx, book, guest.userId)
  await expect(assertSources(ctx, active, guest.userId)).rejects.toThrow()
  await saveReferences(ctx, {
    documentId: active,
    inherit: false,
    pins: [],
    previous: false,
  })
  expect(await get()).toMatchObject({ references: [], chapters: [] })
})

test('rollover keeps a fixed anchor across appends, rolling at the ceiling or after deletion', async () => {
  const source = (n: number) => {
    const lines = Array.from({ length: n },
      (_, i) => ({ uid: String(i), text: 'words', tokens: 10 }))
    return { tokens: n * 10, more: false, lines }
  }
  expect((await rollover(source(10), 100, 'a')).anchor).toBeUndefined()
  const first = await rollover(source(11), 100, 'a')
  expect(first.value.tokens).toBe(80)
  const next = await rollover(source(12), 100, 'a', first.anchor)
  expect(next.anchor).toEqual(first.anchor)
  expect(next.value.tokens).toBe(90)
  const rolled = await rollover(source(14), 100, 'a', first.anchor)
  expect(rolled.anchor?.uid).toBe('6')
  const removed = source(12)
  removed.lines[3].uid = 'changed'
  expect((await rollover(removed, 100, 'a', first.anchor)).anchor?.uid).toBe('4')
  expect((await rollover(source(12), 100, 'b', first.anchor)).anchor?.uid).toBe('4')
})

test('retrieves a 100k-word manuscript from saved chunks and keeps the prompt prefix stable', async () => {
  const { ctx } = skillsDatabase()
  const documentId = await create(ctx, 'The novel')
  const blocks = Array.from({ length: 5000 },
    (_, i) => paragraph('river '.repeat(19) + i, 'p' + i))
  blocks.push(paragraph('Alice Lid', 'caret'))
  const saved = await commit(ctx, await head(ctx, documentId), blocks)
  const plan = await writingPlan(ctx, {
    documentId,
    userId: ctx.userId,
    revision: saved.revision,
    from: 'caret',
    to: 'caret',
  })
  expect(plan.start).toBeGreaterThan(1)
  let reads = 0
  const actions = {
    runQuery: (_ref: unknown, args: ChunkArgs) => {
      reads++
      return writingChunk(ctx, args)
    },
  } as unknown as ActionCtx
  const read = chunkReader(actions, ctx.userId, plan)
  const point = { uid: 'caret', offset: 10 }
  const args: Generation = {
    documentId,
    key: 'attempt',
    from: point,
    to: point,
    operation: 'continue',
    modelId: 'model',
    before: 'full',
    after: 'full',
    revision: saved.revision,
    selection: '',
    prompt: '',
  }
  const credentials = {
    providerId: 'anthropic',
    model: { id: 'model', contextWindow: 256000 },
  }
  const limited = await buildWritingPrompt(read, plan, { ...args, before: 2048 },
    credentials, '')
  expect(reads).toBeLessThan(plan.page.chunks.length)
  expect(limited.anchor).toBeDefined()
  const retry = await buildWritingPrompt(read, plan, {
    ...args,
    before: 2048,
    anchor: limited.anchor,
    prompt: 'Switch to a slower pace.',
  }, credentials, '')
  expect(retry.anchor).toEqual(limited.anchor)
  expect(retry.request(retry.overlap).messages.slice(0, -1)).toEqual(
    limited.request(limited.overlap).messages.slice(0, -1),
  )
  const full = await buildWritingPrompt(read, plan, args, credentials, '')
  expect(reads).toBe(plan.page.chunks.length)
  expect(full.anchor).toBeUndefined()
  expect(full.overlap).toBe('Alice Lid')
  const msgs = full.request(full.overlap).messages
  expect(msgs[1].content).toContain('river 0\n')
  expect(msgs.at(-2)?.content).toContain('river 4999')
  expect(msgs[1].providerOptions?.anthropic).toBeDefined()
  expect(msgs.at(-1)?.providerOptions?.anthropic).toBeUndefined()
  const changed = await buildWritingPrompt(read, plan, { ...args, prompt: 'Slow down.' },
    credentials, '')
  expect(changed.request(changed.overlap).messages.slice(0, -1)).toEqual(
    msgs.slice(0, -1),
  )
  expect(reads).toBe(plan.page.chunks.length)
})

test('preserves line breaks and captions while excluding widget code and file URLs', () => {
  const block = {
    type: 'paragraph',
    content: [
      { type: 'text', text: 'Hi' },
      { type: 'hardBreak' },
      { type: 'text', text: 'there' },
    ],
  }
  expect(manuscriptText(block, 0, 4)).toBe('Hi\n')
  expect(manuscriptText(block, 4)).toBe('there')
  expect(
    manuscriptText({
      type: 'documentEmbed',
      attrs: { title: 'Map', source: '<script/>' },
    }),
  ).toBe('Map')
})

test('clips oversized blocks on grapheme boundaries and reuses a partial block anchor', async () => {
  const text = '🦋e\u0301'.repeat(2400)
  const tokens = await blockTokens(text)
  const input = { lines: [{ uid: 'big', text, tokens }], tokens, more: false }
  const head = await fit(input, 301, false)
  expect(text.startsWith(head.lines[0].text)).toBe(true)
  expect(head.lines[0].text.endsWith('e')).toBe(false)
  const first = await rollover(input, 301, 'same')
  expect(first.anchor?.offset).toBeGreaterThan(0)
  const next = await rollover(input, 301, 'same', first.anchor)
  expect(next.value.lines[0].text).toBe(first.value.lines[0].text)
  expect(text.endsWith(next.value.lines[0].text)).toBe(true)
  expect(next.value.lines[0].text.startsWith('\u0301')).toBe(false)
})
