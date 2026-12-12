import type { Id } from '@cv/convex/_generated/dataModel'
import { readSection } from '@cv/convex/model/documents/agentContext'
import { head, load, save } from '@cv/convex/model/documents/content'
import { create, invite, join, removeMember } from '@cv/convex/model/documents/pages'
import { applyChange, review } from '@cv/convex/model/documents/review'
import { execute, targets } from '@cv/convex/model/documents/tools'
import { encodeStep, validBlocks } from '@cv/core/document-steps'
import { blockId, blockText, paragraph } from '@cv/core/documents'
import { expect, test } from 'bun:test'
import { skillsDatabase } from '~/tests/helpers/skills-db'

async function collaboration() {
  const { ctx, rows } = skillsDatabase()
  const guest = { ...ctx, userId: 'guest' as Id<'users'> }
  const documentId = await create(ctx, 'TODO')
  const agentId = 'agent' as Id<'agents'>
  const sessionId = 'session' as Id<'sessions'>
  const streamId = 'stream' as Id<'streams'>
  rows('agents').push({ _id: agentId, tools: ['search_documents', 'task'] })
  rows('sessions').push({ _id: sessionId, activeAgentId: agentId })
  for (const userId of [ctx.userId, guest.userId]) {
    rows('userSessions').push({ _id: 'row' + userId, userId, sessionId })
  }
  rows('streams').push({
    _id: streamId,
    agentId,
    sessionId,
    invokedBy: guest.userId,
    generation: 1,
    state: { phase: 'streaming' },
    command: { kind: 'invoke' },
  })
  const execution = { streamId, generation: 1 }
  const blocks = async () => load(ctx, (await head(ctx, documentId)).chunks)
  async function share() {
    await join(guest, (await invite(ctx, documentId, false))!)
  }
  function delegate() {
    rows('sessions').push({
      _id: 'child',
      parent: { sessionId },
      documentTargets: [documentId],
      documentCapture: true,
    })
    rows('streams')[0].sessionId = 'child'
  }
  return { ctx, guest, rows, documentId, execution, sessionId, blocks, share, delegate }
}

test('discovery and delegated edits respect the entire group and recheck revocation', async () => {
  const { ctx, guest, documentId, execution, sessionId, blocks, share, delegate } =
    await collaboration()
  expect(await targets(ctx, sessionId, 'TODO', ctx.userId)).toEqual([])
  await share()
  expect(await targets(ctx, sessionId, 'todo', ctx.userId)).toHaveLength(1)
  const args = {
    name: 'edit_document',
    action: 'insert' as const,
    callId: '1',
    documentId,
    execution,
    target: blockId((await blocks())[0]),
    revision: 0,
    immediate: true,
    text: '[ ] Renew passport',
  }
  await expect(execute(ctx, args)).rejects.toThrow()
  delegate()
  expect(await execute(ctx, args)).toMatchObject({ status: 'applied' })
  await execute(ctx, args)
  expect((await blocks()).map(blockText)).toEqual(['', '[ ] Renew passport'])
  const [id] = (await ctx.db.query('documentProposals').collect()).map(p => p._id)
  await review(ctx, { documentId, ids: [id], decision: 'undo' })
  expect((await blocks()).map(blockText)).toEqual([''])
  await removeMember(ctx, documentId, guest.userId)
  await expect(execute(ctx, { ...args, name: 'read_document' })).rejects.toThrow()
})

test('applies proposals over unrelated typing and rejects stale or repeated changes', async () => {
  const { ctx, documentId, execution, blocks, share, delegate } = await collaboration()
  await share()
  delegate()
  const [a, b] = [paragraph('First'), paragraph('Second')]
  const window = { documentId, start: 0, end: 1, key: 'seed' }
  await save(ctx, { ...window, revision: 0, content: JSON.stringify([a, b]) })
  const args = {
    name: 'edit_document',
    action: 'replace' as const,
    callId: '2',
    documentId,
    execution,
    target: blockId(a),
    revision: 1,
    text: 'Revised\n\nAnother paragraph',
  }
  await execute(ctx, args)
  await execute(ctx, { ...args, callId: '3', text: 'Another version' })
  const changes = await ctx.db.query('documentProposals').collect()
  changes.sort((a, b) => a.receipt.localeCompare(b.receipt))
  const step = encodeStep([a, b], [a, paragraph('Other typing', blockId(b))])!
  expect(step).toBeDefined()
  await save(ctx, { ...window, key: 'typing', step: true, revision: 1, content: step })
  const accept = (index: number) =>
    review(ctx, { documentId, ids: [changes[index]._id], decision: 'accept' })
  expect(await accept(0)).toEqual(1)
  expect(await accept(1)).toEqual(0)
  await expect(accept(0)).rejects.toThrow()
  const revised = await blocks()
  expect(revised.map(blockText)).toEqual(['Revised', 'Another paragraph', 'Other typing'])
  const modified = paragraph('Someone edited this', blockId(revised[1]))
  const concurrent = [revised[0], modified, revised[2]]
  expect(applyChange(concurrent, changes[0], true)).toBe(false)
  expect(concurrent).toEqual([revised[0], modified, revised[2]])
  expect((await ctx.db.get(changes[1]._id))?.state).toBe('stale')
  await review(ctx, { documentId, ids: [changes[0]._id], decision: 'undo' })
  expect((await blocks()).map(blockText)).toEqual(['First', 'Other typing'])
})

test('reads long prose across tool calls without dropping text or splitting Unicode', async () => {
  const { ctx, documentId } = await collaboration()
  const long = 'a'.repeat(23999) + '🦋 and the end.'
  const content = [paragraph('Opening'), paragraph(long), paragraph('Closing')]
  await save(ctx, {
    documentId,
    key: 'story',
    revision: 0,
    start: 0,
    end: 1,
    content: JSON.stringify(content),
  })
  const current = await head(ctx, documentId)
  const first = await readSection(ctx, current)
  expect(first.blocks.map(b => b.text)).toEqual(['Opening'])
  const middle = await readSection(ctx, current, first.next)
  expect(middle.blocks[0].text).toHaveLength(23999)
  const last = await readSection(ctx, current, middle.next, middle.nextOffset)
  expect(middle.blocks[0].text + last.blocks[0].text).toBe(long)
  expect(last.blocks[1].text).toBe('Closing')
  expect(last.next).toBeUndefined()
})

test('rejects invalid rich text, repeated identities and oversized executable embeds', () => {
  const block = paragraph('hello')
  expect(validBlocks([block, block])).toBe(false)
  expect(validBlocks([{ ...block, content: [{ type: 'unknown' }] }])).toBe(false)
  expect(
    validBlocks([{
      type: 'documentEmbed',
      attrs: { uid: 'w', kind: 'widget', title: 'Demo', source: 'x'.repeat(65536) },
    }]),
  ).toBe(false)
})
