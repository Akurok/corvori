import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { saveRecall } from '@cv/convex/model/memory/access'
import { changeMemory } from '@cv/convex/model/memory/records'
import { addVersion, insertMessage, setSelectedVersion } from '@cv/convex/model/messageContents'
import { prepareProviderRequest } from '@cv/convex/model/stream/engineRequest'
import { _getProviderHistorySnapshot } from '@cv/convex/model/stream/providerHistory'
import type { StreamContext } from '@cv/convex/model/stream/types'
import type { MemoryExcerpt } from '@cv/convex/validators/memories'
import type { MemoryTurn } from '@cv/convex/validators/memoryTools'
import { expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'

import { agent, jsonResponse, OTHER, providerData, SELF, USER, withFetch } from '~/tests/helpers/provider-history'
import { skillsDatabase } from '~/tests/helpers/skills-db'
import { readyIndex } from './fixture'

const execution = { streamId: 'stream' as Id<'streams'>, generation: 1 }
const sessionId = 'session' as Id<'sessions'>

function fixture() {
  const f = skillsDatabase({ by_messageId_version_segment: ['segmentIndex'] })
  const data = providerData() as StreamContext
  data.memoryReady = true
  const index = readyIndex(f)
  data.agent = { ...agent({ memoriesEnabled: true }), home: null }
  f.rows('agents').push(data.agent)
  f.rows('sessions').push({ _id: sessionId, ownerId: USER })

  let time = 0
  const insert = f.db.insert
  f.db.insert = (table, fields) => insert(table, { ...fields, _creationTime: ++time })
  const stream = {
    ...data.stream,
    _id: execution.streamId,
    generation: execution.generation,
    sessionId,
    agentId: SELF,
    invokedBy: USER,
    command: { kind: 'invoke' },
    state: { phase: 'streaming' },
  } as StreamContext['stream']
  f.rows('streams').push(stream)

  let matches: MemoryExcerpt[] = []
  let searchCount = 0
  let contextWindow: number | undefined
  const action = {
    runQuery: async (ref: never, args: never) => {
      switch (getFunctionName(ref)) {
        case 'streams:_getProviderHistorySnapshot':
          return _getProviderHistorySnapshot(f.ctx, args)
        case 'streams:_getStepModel':
          return {
            modelId: 'gpt-5',
            credentials: { providerId: 'openai', apiKey: 'fixture' },
            contextWindow,
            trimContext: contextWindow !== undefined,
          }
        case 'memories:_searchIndex':
          return index
        case 'memories:_candidates':
          searchCount++
          return matches
        default:
          throw new Error(`Unexpected query ${getFunctionName(ref)}`)
      }
    },
    runMutation: async (
      ref: never,
      args: { execution: MemoryTurn; recalled: MemoryExcerpt[] },
    ) => {
      expect(getFunctionName(ref)).toBe('memories:_saveRecall')
      return saveRecall(f.ctx, args.execution, args.recalled)
    },
    vectorSearch: async () =>
      matches.length ? [{ _id: 'vec-1' as Id<'memoryVectors'>, _score: 0.9 }] : [],
  } as unknown as ActionCtx

  async function message(text: string, fields: Partial<Doc<'messages'>> = {}) {
    return insertMessage(f.ctx, {
      sessionId,
      sender: { type: 'user', id: USER },
      status: 'done',
      role: 'user',
      ...fields,
    }, text ? [{ type: 'text', text }] : [])
  }

  async function start(prompt: string) {
    const input = await message(prompt)
    const reply = await message('', {
      sender: { type: 'agent', id: SELF },
      status: 'processing',
      role: 'assistant',
    })
    setActiveReply(reply)
    stream.contextBoundaryCreationTime =
      (await f.ctx.db.get(input.messageId))!._creationTime
    return reply
  }

  function setActiveReply(
    reply: { messageId: Id<'messages'>; contentId: Id<'messageContents'> },
  ) {
    stream.state.processingMessageId = reply.messageId
    stream.state.processingContentId = reply.contentId
  }

  async function replyText(text: string) {
    await f.db.patch(stream.state.processingContentId!, {
      parts: [{ type: 'text', text }],
    })
    await f.db.patch(stream.state.processingMessageId!, {
      contextEligible: true,
      status: 'done',
    })
  }

  async function request(window?: number) {
    contextWindow = window
    data.stream = stream
    const reply = (await f.ctx.db.get(stream.state.processingMessageId!))!
    data.output = { ...reply, parts: [] }
    const request = await withFetch(() => jsonResponse([0.1]),
      () =>
        prepareProviderRequest(
          { ctx: action, data, execution } as never,
          {
            names: [],
            manifest: { names: [] },
            replay: { wireDefinitions: [] },
          } as never,
          { promptItems: [] },
        ))
    return request!.messages
  }

  async function memory(text: string, agentId = SELF) {
    const { id } = await changeMemory(f.ctx, agentId, { kind: 'add', text })
    return { id, revision: 1, text }
  }

  async function edit(excerpt: MemoryExcerpt, text: string) {
    await changeMemory(f.ctx, SELF, { kind: 'edit', ...excerpt, text })
    return { ...excerpt, revision: excerpt.revision + 1, text }
  }

  return {
    ...f,
    data,
    stream,
    message,
    start,
    setActiveReply,
    replyText,
    request,
    memory,
    edit,
    get searchCount() {
      return searchCount
    },
    rank: (...excerpts: MemoryExcerpt[]) => {
      matches = excerpts
    },
  }
}

test('replays the original request prefix and fills its new recall from unseen matches', async () => {
  const f = fixture()
  const first = await f.start('Initial question')
  const original = await f.memory('Original snapshot')
  f.rank(original)
  const initial = await f.request()
  expect(initial).toEqual([
    {
      role: 'system',
      content: '<system-note>\nRelevant memories:\n- Original snapshot\n</system-note>',
    },
    {
      role: 'user',
      content: [{ type: 'text', text: 'Initial question' }],
    },
  ])
  await f.db.patch(first.contentId, {
    parts: [{
      type: 'tool-search_memories',
      state: 'output-available',
      toolCallId: 'memory-search',
      input: { query: 'Follow-up' },
      output: [],
    }],
  })
  const resumed = await f.request()
  expect(resumed.slice(0, initial.length)).toEqual(initial)
  expect(resumed.some(message => message.role === 'tool')).toBe(true)
  expect(f.searchCount).toBe(1)
  await f.replyText('First answer')

  const next = await f.start('Follow-up question')
  const edited = await f.edit(original, 'Edited in the bank')
  const unseen = await Promise.all(
    ['Second', 'Third', 'Fourth'].map(text => f.memory(text)),
  )
  f.rank(edited, ...unseen)
  const followup = await f.request()
  expect(JSON.stringify(followup.slice(0, initial.length))).toBe(JSON.stringify(initial))
  expect(JSON.stringify(followup)).not.toContain(edited.text)
  expect((await f.ctx.db.get(next.messageId))?.metadata?.recalledMemories).toEqual(unseen)
  expect((await f.ctx.db.get(first.messageId))?.metadata?.recalledMemories).toEqual([
    original,
  ])
  expect(f.searchCount).toBe(2)
})

test.each(['summary', 'contextReset'] as const)('recalls again after a %s boundary',
  async (type) => {
    const f = fixture()
    const first = await f.start('Question before the boundary')
    const original = await f.memory('Before boundary')
    f.rank(original)
    await f.request()
    await f.replyText('Answer before the boundary')

    const reply = (await f.ctx.db.get(first.messageId))!
    await f.message(type === 'summary' ? 'Summary text' : '', {
      type,
      role: 'assistant',
      summaryBoundaryCreationTime: type === 'summary' ? reply._creationTime : undefined,
    })
    await f.start('Question after the boundary')
    const current = await f.edit(original, 'After boundary')
    f.rank(current)
    const text = JSON.stringify(await f.request())
    expect(text).toContain(current.text)
    expect(text).not.toContain(original.text)
    expect(text).not.toContain('Answer before the boundary')
  })

test('recalls again after token trimming and deduplicates if the old turn returns', async () => {
  const f = fixture()
  await f.start('History '.repeat(400))
  const original = await f.memory('Original recalled wording')
  f.rank(original)
  await f.request()
  await f.replyText('Answer in the old turn')

  await f.start('Short question')
  const current = await f.edit(original, 'Recalled after trimming')
  f.rank(current)
  const trimmed = JSON.stringify(await f.request(160))
  expect(trimmed).toContain(current.text)
  expect(trimmed).not.toContain(original.text)

  const widened = JSON.stringify(await f.request(1024))
  expect(widened).toContain(original.text)
  expect(widened).not.toContain(current.text)
  expect(f.searchCount).toBe(2)
})

test('replays own snapshots with recall off and excludes legacy and other-agent excerpts', async () => {
  const f = fixture()
  const own = await f.memory('Own frozen excerpt')
  const legacy = await f.memory('Legacy excerpt')
  const foreign = await f.memory('Private to the other agent', OTHER)
  for (
    const [excerpt, owner, replay] of [
      [own, SELF, true],
      [legacy, SELF, undefined],
      [foreign, OTHER, true],
    ] as const
  ) {
    await f.message('An earlier reply', {
      role: 'assistant',
      sender: { type: 'agent', id: owner },
      metadata: { recalledMemories: [excerpt], replayRecalledMemories: replay },
    })
  }
  await changeMemory(f.ctx, SELF, { kind: 'delete', id: own.id, revision: own.revision })
  await f.start('Question with recall off')
  f.data.agent.memoriesEnabled = false
  const text = JSON.stringify(await f.request())
  expect(text).toContain(own.text)
  expect(text).not.toContain(legacy.text)
  expect(text).not.toContain(foreign.text)
  expect(f.searchCount).toBe(0)
})

test('freezes an empty decision when the new note would exceed the token budget', async () => {
  const f = fixture()
  await f.message('Keep this input')
  await f.message('Keep this reply', {
    role: 'assistant',
    sender: { type: 'agent', id: SELF },
  })
  const reply = await f.start('New question')
  const large = await f.memory('Too large '.repeat(130))
  f.rank(large)
  const trimmed = JSON.stringify(await f.request(64))
  expect(trimmed).toContain('Keep this reply')
  expect(trimmed).not.toContain('Too large')
  expect((await f.ctx.db.get(reply.messageId))?.metadata?.recalledMemories).toEqual([])
  expect(JSON.stringify(await f.request(1024))).toBe(trimmed)
  expect(f.searchCount).toBe(1)
})

test('regenerates against the earlier boundary and restores snapshots by reply version', async () => {
  const f = fixture()
  const first = await f.start('Original question')
  const original = await f.memory('Version one')
  f.rank(original)
  await f.request()
  await f.replyText('Original reply')
  await f.message('Later question')

  const previous = (await f.ctx.db.get(first.messageId))!
  const previousVersion = previous.selectedVersion
  const retry = await addVersion(f.ctx, { message: previous })
  await f.db.patch(first.messageId, { status: 'processing' })
  f.setActiveReply({ messageId: first.messageId, contentId: retry.contentId })
  f.stream.command = { kind: 'retry', previousVersion }
  const current = await f.edit(original, 'Version two')
  f.rank(current)
  const request = JSON.stringify(await f.request())
  expect(request).toContain(current.text)
  expect(request).not.toContain(original.text)
  expect(request).not.toContain('Later question')
  await f.replyText('Regenerated reply')

  const reply = (await f.ctx.db.get(first.messageId))!
  await setSelectedVersion(f.ctx, reply, previousVersion)
  expect((await f.ctx.db.get(first.messageId))?.metadata).toMatchObject({
    recalledMemories: [original],
    replayRecalledMemories: true,
  })
})
