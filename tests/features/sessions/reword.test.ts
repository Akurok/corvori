import type { Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { editMessagePart } from '@cv/convex/model/chat/mutations'
import { estimateTokens } from '@cv/convex/model/context'
import { create, list, remove } from '@cv/convex/model/prompts'
import { reword } from '@cv/convex/model/reword/generate'
import { readReword, readRewordHistory } from '@cv/convex/model/reword/reads'
import type { RewordArgs } from '@cv/convex/validators/reword'
import { OPENAI_COMPATIBLE_PROVIDER_KEY } from '@cv/core/provider-registry'
import { DEFAULT_REWORD_CONTEXT } from '@cv/core/reword'
import { expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { skillsDatabase } from '~/tests/helpers/skills-db'
import { startTitleProvider } from '~/tests/helpers/title-provider'

const messageId = 'rewrite-target' as Id<'messages'>
const selection = 'Keep the gate closed.'
const targetText = `The wind was rising. ${selection} The key was missing.`
const args: RewordArgs = {
  messageId,
  version: 1,
  part: { segmentIndex: 0, partIndex: 0 },
  selection,
  prompt: 'Improve clarity.',
  modelId: 'title-model',
  context: DEFAULT_REWORD_CONTEXT,
}

function fixture(baseURL?: string) {
  const { ctx, rows } = skillsDatabase({
    by_sessionId_status_contextEligible: ['_creationTime'],
    by_sessionId_type_status: ['_creationTime'],
    by_messageId_version_segment: ['messageId', 'version', 'segmentIndex'],
    by_ownerId_scope_order: ['order'],
  })
  rows('sessions').push({
    _id: 'session',
    ownerId: 'owner',
    activeAgentId: 'agent',
    model: { id: args.modelId },
  })
  rows('agents').push({ _id: 'agent', ownerId: 'owner' })
  rows('users').push({ _id: 'owner', subject: 'owner' }, {
    _id: 'guest',
    subject: 'guest',
  })
  rows('userSessions').push({
    _id: 'membership',
    sessionId: 'session',
    userId: 'owner',
    role: 'owner',
  })
  rows('modelProviders').push({
    _id: 'provider',
    ownerId: 'owner',
    key: OPENAI_COMPATIBLE_PROVIDER_KEY,
    enabled: true,
    baseURL,
    models: [{ id: args.modelId, contextWindow: 16_384, outputTokens: 512 }],
  })
  rows('credentials').push({
    _id: 'credential',
    ownerId: 'owner',
    scope: 'provider',
    ref: 'provider',
    apiKey: 'fixture',
  })

  function message(
    id: string,
    time: number,
    text: string,
    extra: Record<string, unknown> = {},
  ) {
    rows('messages').push({
      _id: id,
      _creationTime: time,
      sessionId: 'session',
      role: 'assistant',
      sender: { type: 'agent', id: 'agent' },
      status: 'done',
      selectedVersion: 1,
      contextEligible: true,
      ...extra,
    })
    rows('messageContents').push({
      _id: `part-${id}`,
      messageId: id,
      version: 1,
      segmentIndex: 0,
      parts: [{ type: 'text', text }],
    })
  }
  message('before-reset', 1, 'Excluded by reset')
  message('reset', 2, '', { type: 'contextReset', role: 'system' })
  message('summarized', 3, 'Excluded by summary')
  message('summary', 4, 'Summary text', {
    type: 'summary',
    summaryBoundaryCreationTime: 3,
  })
  message('recent', 5,
    'Distant earlier text ' + 'previous '.repeat(2050) + 'Eligible recent text')
  message(messageId, 6, targetText)
  rows('messageContents').push({
    _id: 'second-segment',
    messageId,
    version: 1,
    segmentIndex: 1,
    parts: [{ type: 'text', text: 'A separate segment.' }],
  }, {
    _id: 'old-version',
    messageId,
    version: 0,
    segmentIndex: 0,
    parts: [{ type: 'text', text: 'Excluded stale version' }],
  })
  message('hidden-later', 7, 'Excluded ineligible text', { contextEligible: false })
  message('next', 8,
    'Nearest later text ' + 'future '.repeat(2050) + 'Distant later text')
  message('later-summary', 9, 'Excluded later summary', { type: 'summary' })
  message('later', 10, 'A later reply')
  message('later-reset', 11, '', { type: 'contextReset', role: 'system' })
  message('after-reset', 12, 'Excluded by later reset')

  const action = {
    auth: { getUserIdentity: async () => ({ subject: 'owner' }) },
    runQuery: async (ref: Parameters<typeof getFunctionName>[0], input: never) => {
      if (getFunctionName(ref) === 'chat:_readReword') return readReword(ctx, input)
      if (getFunctionName(ref) === 'chat:_readRewordHistory') {
        return readRewordHistory(ctx, input)
      }
      throw new Error(`Unexpected query ${getFunctionName(ref)}`)
    },
  } as unknown as ActionCtx
  return { ctx, rows, action }
}

test('reword includes only the selected context and respects boundaries in both directions', async () => {
  const { server, requests } = startTitleProvider()
  try {
    const { action } = fixture(server.url.href)
    const result = await reword(action, args)
    expect(result).toBe('Un fine settimana romano')
    const sent = (index: number) =>
      requests[index].messages.find(({ role }) => role === 'user')!.content
    expect(sent(0)).toContain(args.selection)
    expect(sent(0)).not.toContain('Eligible recent text')
    expect(sent(0)).not.toContain('Nearest later text')
    expect(sent(0)).not.toContain('The key was missing')

    // Older clients still send a single value for earlier messages.
    await reword(action, { ...args, context: 2048 })
    const recent = sent(1).split('Earlier messages for reference:\n')[1]
    expect(recent).toContain('Eligible recent text')
    expect(recent).not.toContain('Summary text')
    expect(recent).not.toContain('Distant earlier text')
    expect(await estimateTokens(recent)).toBeLessThanOrEqual(2048)

    await reword(action, {
      ...args,
      context: { before: 0, after: 2048, includeFullMessage: false },
    })
    const later = sent(2).split('Later messages for reference:\n')[1]
    expect(later).toContain('Nearest later text')
    expect(later).not.toContain('Distant later text')
    expect(await estimateTokens(later)).toBeLessThanOrEqual(2048)
    expect(sent(2)).not.toContain('Eligible recent text')
    expect(sent(2)).not.toContain('Excluded')

    await reword(action, {
      ...args,
      context: { before: 0, after: 0, includeFullMessage: true },
    })
    expect(sent(3)).toContain(targetText)
    expect(sent(3)).toContain('A separate segment.')
    expect(sent(3)).not.toContain('Eligible recent text')
    expect(sent(3)).not.toContain('Nearest later text')
    expect(sent(3)).not.toContain('Excluded')

    const both = {
      ...args,
      context: { before: 'full', after: 'full', includeFullMessage: true },
    } as const
    await reword(action, both)
    const combined = sent(4)
    const sections = [
      'Summary text',
      'Eligible recent text',
      targetText,
      'Nearest later text',
      'A later reply',
    ]
    const positions = sections.map((text) => combined.indexOf(text))
    expect(positions[0]).toBeGreaterThanOrEqual(0)
    expect(
      positions.every((position, index) => !index || position > positions[index - 1]),
    ).toBe(true)
    expect(combined).not.toContain('Excluded')

    const smallWindow = fixture(server.url.href)
    smallWindow.rows('modelProviders')[0].models = [{
      id: args.modelId,
      contextWindow: 4096,
      outputTokens: 512,
    }]
    expect(await reword(smallWindow.action, both)).toBe(result)
    const limited = sent(5)
    expect(limited).toContain(targetText)
    expect(limited).toContain('Eligible recent text')
    expect(limited).toContain('Nearest later text')
    expect(limited).not.toContain('Distant earlier text')
    expect(limited).not.toContain('Distant later text')
    const input = requests[5].messages.map(({ content }) => content).join('\n')
    expect(await estimateTokens(input)).toBeLessThanOrEqual(4096 - 512)
  } finally {
    server.stop(true)
  }
})

test('reword denies nonmembers and replacement rejects stale source text', async () => {
  const { ctx, rows } = fixture()
  await expect(
    readReword(ctx, { ...args, context: DEFAULT_REWORD_CONTEXT, subject: 'guest' }),
  ).rejects.toMatchObject({
    data: { code: 404 },
  })
  const owner = { ...ctx, userId: 'owner' as Id<'users'> }
  await expect(editMessagePart(owner, {
    messageId,
    ...args.part,
    text: 'Open the gate.',
    rewriteSource: { version: 1, text: 'An earlier edit' },
  })).rejects.toMatchObject({ data: { code: 409 } })
  await expect(editMessagePart(owner, {
    messageId,
    ...args.part,
    text: '#eval\nreturn 1\n#end',
    rewriteSource: { version: 1, text: targetText },
  })).rejects.toMatchObject({ data: { code: 400 } })
  const row = rows('messageContents').find((entry) => entry.messageId === messageId)
  expect(row?.parts).toEqual([{ type: 'text', text: targetText }])
})

test('reword rejects a full message that cannot fit the model input', async () => {
  const { action, rows } = fixture('http://127.0.0.1:1')
  rows('modelProviders')[0].models = [{ id: args.modelId, contextWindow: 512 }]
  const row = rows('messageContents').find(({ _id }) => _id === `part-${messageId}`)!
  row.parts = [{ type: 'text', text: targetText + ' another word'.repeat(512) }]
  await expect(reword(action, {
    ...args,
    context: { ...DEFAULT_REWORD_CONTEXT, includeFullMessage: true },
  })).rejects.toMatchObject({
    data: {
      code: 413,
      message: expect.stringContaining(
        'The full message exceeds the model context window',
      ),
    },
  })
})

test('saving a Reword prompt makes it visible only to its owner in that scope', async () => {
  const { ctx } = fixture()
  const owner = { ...ctx, userId: 'owner' as Id<'users'> }
  const guest = { ...ctx, userId: 'guest' as Id<'users'> }
  const promptId = await create(owner, {
    scope: 'reword',
    item: {
      id: 'draft',
      role: 'system',
      name: ' Clarity ',
      content: ' Improve clarity. ',
      enabled: true,
      visible: true,
    },
  })
  expect(await list(owner, { scope: 'reword' })).toMatchObject([
    {
      item: {
        name: 'Clarity',
        content: 'Improve clarity.',
        role: 'user',
        visible: false,
      },
    },
  ])
  expect(await list(owner, { scope: 'library' })).toEqual([])
  expect(await list(guest, { scope: 'reword' })).toEqual([])
  await expect(remove(guest, { promptId })).rejects.toMatchObject({
    data: { code: 404 },
  })
})
