import type { Id } from '@cv/convex/_generated/dataModel'
import { head, load, save } from '@cv/convex/model/documents/content'
import { create } from '@cv/convex/model/documents/pages'
import { review } from '@cv/convex/model/documents/review'
import { notifyAgentEvent } from '@cv/convex/model/notifications/records'
import { blockId, blockText, paragraph } from '@cv/core/documents'
import { expect, test } from 'bun:test'
import { captureRequest } from '~/tests/helpers/provider-request'
import { skillRequests } from '~/tests/helpers/skill-requests'

const sketch = 'Alice watched the rabbits dart between the roots of an old willow.'

async function openPage(fixture: ReturnType<typeof skillRequests>) {
  const { agent, ctx, db } = fixture
  agent.tools = []
  const documentId = await create(ctx, 'Untitled')
  await db.patch('session', { documentId, folderId: undefined })
  await db.patch(documentId, { sessionId: 'session' })
  const original = paragraph(sketch)
  await save(ctx, {
    documentId,
    start: 0,
    end: 1,
    key: 'opening',
    revision: 0,
    content: JSON.stringify([original]),
  })
  const blocks = async () => load(ctx, (await head(ctx, documentId)).chunks)
  return { documentId, original, blocks }
}

test('prepares the saved page for sidebar agents without persisting it in chat', async () => {
  const fixture = skillRequests('/fixture-documents')
  try {
    const { documentId } = await openPage(fixture)
    const turn = (await fixture.nextTurn('Replace the sketch with a story'))!
    expect(turn.systemPrompt).toContain('Frozen instructions')
    expect(turn.systemPrompt).toContain('edit_document')
    expect(turn.systemPrompt).not.toContain(sketch)
    for (const provider of ['openai', 'anthropic']) {
      const request = await captureRequest(provider, turn)
      const input = JSON.stringify(
        provider === 'openai' ? request.input : request.messages,
      )
      expect(input).toContain(sketch)
      expect(input).toContain(documentId)
      expect(JSON.stringify(request.tools)).toContain('edit_document')
    }
    expect(JSON.stringify(fixture.rows('messageContents'))).not.toContain(sketch)
    const latest = 'The willow disappeared.'
    await save(fixture.ctx, {
      documentId,
      start: 0,
      end: 1,
      revision: 1,
      key: 'second',
      content: JSON.stringify([paragraph(latest)]),
    })
    const next = (await fixture.nextTurn('What changed?'))!
    expect(next.systemPrompt).toEqual(turn.systemPrompt)
    expect(JSON.stringify(next.messages)).toContain(latest)
    expect(JSON.stringify(next.messages)).not.toContain(sketch)
  } finally {
    fixture.restore()
  }
})

test('a heading-free page can be read, revised and undone through sidebar tools', async () => {
  const fixture = skillRequests('/fixture-documents')
  try {
    const { ctx } = fixture
    const { documentId, original, blocks } = await openPage(fixture)
    const { tools, output } = (await fixture.nextTurn('Replace the sketch with a story'))!
    const call = (name: string, input = {}) =>
      tools[name].execute!(input, { toolCallId: name, messages: [], context: undefined })
    const outline = await call('get_document_outline')
    expect(outline).toMatchObject({
      childPages: [],
      blockCount: 1,
      wordCount: 12,
      preview: sketch,
    })
    const response = fixture.rows('messageContents').find(row =>
      row.messageId === output._id
    )!
    response.parts = [{
      type: 'tool-get_document_outline',
      toolCallId: 'get_document_outline',
      state: 'output-available',
      input: {},
      output: outline,
    }]
    const next = (await fixture.repeat())!
    const evidence = next.messages.find(message => message.role === 'tool')
    expect(JSON.stringify(evidence)).toContain(sketch)

    const target = blockId(original)
    expect(await call('read_document')).toMatchObject({
      revision: 1,
      blocks: [{ id: target, type: 'paragraph', text: sketch }],
    })
    const text = 'One rabbit stopped.\nIt waited.\n\nIt looked at Alice.'
    const result = await call('edit_document', {
      action: 'replace',
      target,
      revision: 1,
      text,
    })
    expect(result).toMatchObject({ status: 'pending' })
    expect(await blocks()).toEqual([original])
    const [proposal] = await ctx.db.query('documentProposals').collect()
    const change = { documentId, ids: [proposal._id] }
    await review(ctx, { ...change, decision: 'accept' })
    const accepted = await blocks()
    expect(accepted.map(blockText)).toEqual(text.split('\n\n'))
    expect(accepted[0].content?.[1].type).toBe('hardBreak')
    expect(blockId(accepted[0])).toBe(target)
    expect(blockId(accepted[1])).not.toBe(target)
    await review(ctx, { ...change, decision: 'undo' })
    expect(await blocks()).toEqual([original])
  } finally {
    fixture.restore()
  }
})

test('the sidebar respects plan mode and ordinary chats keep their own instructions', async () => {
  const fixture = skillRequests('/fixture-documents')
  try {
    const { db } = fixture
    const { original } = await openPage(fixture)
    await db.patch('session', { mode: 'plan' })
    const turn = (await fixture.nextTurn())!
    expect(turn.systemPrompt).toContain('read-only')
    await expect(
      turn.tools.edit_document.execute!({
        action: 'delete',
        revision: 1,
        target: blockId(original),
      }, { toolCallId: 'delete', messages: [], context: undefined }),
    ).rejects.toThrow('plan mode')
    await db.patch('session', { documentId: undefined, mode: 'normal' })
    const chat = (await fixture.nextTurn())!
    expect(chat.systemPrompt).toBe('Frozen instructions')
    expect(JSON.stringify(chat.messages)).not.toContain(sketch)
  } finally {
    fixture.restore()
  }
})

test('a participant without page access prevents sending any preview', async () => {
  const fixture = skillRequests('/fixture-documents')
  try {
    await openPage(fixture)
    await fixture.nextTurn()
    fixture.rows('userSessions').push({
      _id: 'extra',
      sessionId: 'session',
      userId: 'guest',
      role: 'member',
    })
    await expect(fixture.repeat()).rejects.toThrow('Document conversation unavailable')
    await notifyAgentEvent(fixture.ctx, {
      sessionId: 'session' as Id<'sessions'>,
      agentId: 'agent' as Id<'agents'>,
      kind: 'turn_completed',
      preview: sketch,
    })
    expect(fixture.rows('notifications')).toHaveLength(0)
  } finally {
    fixture.restore()
  }
})
