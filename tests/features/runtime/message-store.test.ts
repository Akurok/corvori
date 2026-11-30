/// <reference types="bun-types" />
import {
  type MessageStoreInput,
  createMessageStore,
} from '@cv/client/lib/chat/message-store'
import type { MessageRecord, PartMetadata } from '@cv/client/lib/chat/types'
import { MESSAGE_PAGE_BUDGET_BYTES } from '@cv/core/const'
import type { UIMessage } from 'ai'
import { describe, expect, test } from 'bun:test'

const message = (id: string): UIMessage => ({
  id,
  role: 'assistant',
  parts: [{ type: 'text', text: id }],
})

const record = (id: string): MessageRecord =>
  ({
    sender: { type: 'agent', id: 'agent_1' },
    _id: id,
    position: id.replace(/^M(\d+)$/, (_, n) => `M${n.padStart(4, '0')}`),
    selectedVersion: 1,
    segments: [{ index: 0, partCount: 1 }],
    hasOlderSegments: false,
    hasNewerSegments: false,
  }) as unknown as MessageRecord

function input(ids: string[]): MessageStoreInput {
  return {
    results: ids.map(message),
    controls: {
      extendOlder: () => false,
      extendNewer: () => false,
      returnToLatest: () => {},
      returnToOldest: () => {},
      anchorAround: () => {},
    },
    meta: {
      pageRevision: 0,
      navigationRevision: 0,
      isLoadingFirstPage: false,
      canLoadOlder: false,
      canLoadNewer: false,
      isAtLiveTail: true,
      isLoadingOlder: false,
      isLoadingNewer: false,
    },
    messageMetaByMessage: new Map(ids.map((id) => [id, record(id)])),
    partMetaByMessage: new Map(ids.map((id) => [id, {} as PartMetadata])),
    groupBySender: false,
  }
}

function segmentedInput(indices: number[]): MessageStoreInput {
  const messageId = 'streaming-message'
  const sizeBytes = indices.length * MESSAGE_PAGE_BUDGET_BYTES
  return {
    ...input([messageId]),
    results: [
      {
        ...message(messageId),
        parts: indices.map((index) => ({ type: 'text', text: String(index) })),
      },
    ],
    messageMetaByMessage: new Map([
      [
        messageId,
        {
          ...record(messageId),
          sizeBytes,
          segments: indices.map((index) => ({
            index,
            partCount: 1,
            sizeBytes: MESSAGE_PAGE_BUDGET_BYTES,
          })),
          hasOlderSegments: indices[0] > 0,
        },
      ],
    ]),
  }
}

function contextInput(ids: string[]): MessageStoreInput {
  const value = input(ids)
  const order = ['U', 'W', 'S', 'A', 'N']
  for (const [id, meta] of value.messageMetaByMessage) {
    meta.position = String(order.indexOf(id))
  }
  for (const [id, type] of [
    ['W', 'workspace'],
    ['S', 'skills'],
  ] as const) {
    if (!ids.includes(id)) continue
    value.messageMetaByMessage.set(id, {
      ...value.messageMetaByMessage.get(id)!,
      type,
      hidden: true,
      extra: { anchorMessageId: 'A' as never },
    })
    value.results = value.results.map((item) =>
      item.id === id ? { ...item, role: 'system' } : item,
    )
  }
  return value
}

test('keeps each send keyed through out-of-order confirmation of identical text', () => {
  const store = createMessageStore()
  const first = 'optimistic:first'
  const second = 'optimistic:second'

  function sync(sends: [id: string, clientSendId: string][]) {
    const value = input(sends.map(([id]) => id))
    for (const [id, clientSendId] of sends) {
      value.messageMetaByMessage.get(id)!.clientSendId = clientSendId
    }
    for (const item of value.results) {
      item.role = 'user'
      item.parts = [{ type: 'text', text: 'Same message' }]
      if (item.id === 'confirmed-second') {
        item.parts.unshift({
          type: 'file',
          url: 'attachment:1',
          mediaType: 'text/plain',
        })
        value.messageMetaByMessage.get(item.id)!.segments = [
          { index: 0, partCount: 1, sizeBytes: 64 },
          { index: 1, partCount: 1, sizeBytes: 64 },
        ]
      }
    }
    store.sync(value)
  }

  sync([
    [first, 'first'],
    [second, 'second'],
  ])
  const keys = (id: string) =>
    store
      .getRows()
      .filter((row) => row.messageId === id)
      .map((row) => row.key)
  const firstKeys = keys(first)
  const secondKeys = keys(second)

  sync([
    ['confirmed-second', 'second'],
    [first, 'first'],
  ])
  expect(store.getIds()).toEqual(['confirmed-second', first])
  expect(keys(first)).toEqual(firstKeys)
  expect(keys('confirmed-second')).toEqual([
    secondKeys[0],
    expect.any(String),
    secondKeys[1],
  ])
  expect(keys(second)).toEqual([])

  sync([
    ['confirmed-second', 'second'],
    ['confirmed-first', 'first'],
  ])
  expect(store.getIds()).toEqual(['confirmed-second', 'confirmed-first'])
  expect(keys('confirmed-first')).toEqual(firstKeys)
})

describe('context note display order', () => {
  test('preserves the server order of incoming notes before a streaming answer', () => {
    const store = createMessageStore()
    const pending = contextInput(['U', 'A'])
    pending.results[1] = { ...message('A'), parts: [] }
    store.sync(pending)

    const streaming = contextInput(['U', 'W', 'S', 'A'])
    streaming.results[3].parts = [
      { type: 'text', text: 'Reply', state: 'streaming' },
    ]
    store.sync(streaming)
    expect(store.getIds()).toEqual(['U', 'W', 'S', 'A'])
    expect(store.getResults().map((item) => item.id)).toEqual(store.getIds())
    expect([...new Set(store.getRows().map((row) => row.messageId))]).toEqual(
      store.getIds(),
    )
    expect(store.getIsLast('A')).toBe(true)

    store.sync(contextInput(['U', 'W', 'S', 'A']))
    expect(store.getIds()).toEqual(['U', 'W', 'S', 'A'])
  })

  test('does not retain a deleted note that displayed before the live boundary', () => {
    const store = createMessageStore()
    store.sync(contextInput(['U', 'W', 'S', 'A']))
    store.sync(contextInput(['U', 'S', 'A']))
    expect(store.getIds()).toEqual(['U', 'S', 'A'])
    expect(store.getMessage('W')).toBeNull()
  })

  test('keeps a note at the page edge when its anchor is unloaded', () => {
    const store = createMessageStore()
    const tail = contextInput(['W', 'S'])
    tail.meta.isAtLiveTail = false
    store.sync(tail)
    expect(store.getIds()).toEqual(['W', 'S'])

    const history = contextInput(['U', 'W', 'S', 'A', 'N'])
    history.meta.isAtLiveTail = false
    store.sync(history)
    expect(store.getIds()).toEqual(['U', 'W', 'S', 'A', 'N'])
  })
})

describe('message store evict', () => {
  test('removes a deleted message and its metadata', () => {
    const store = createMessageStore()
    store.sync(input(['A', 'B', 'C']))
    store.evict('A')

    expect(store.getIds()).toEqual(['B', 'C'])
    expect(store.getMessage('A')).toBeNull()
    expect(store.getMessageMetadata('A')).toBeUndefined()
    expect(store.getRows().some((row) => row.messageId === 'A')).toBe(false)
  })

  test('notifies subscribers', () => {
    const store = createMessageStore()
    store.sync(input(['A', 'B']))

    let notified = 0
    store.subscribe(() => notified++)
    store.evict('A')

    expect(notified).toBe(1)
    expect(store.getIds()).toEqual(['B'])
  })

  test('ignores unknown ids without notifying', () => {
    const store = createMessageStore()
    store.sync(input(['A']))

    let notified = 0
    store.subscribe(() => notified++)
    store.evict('missing')

    expect(notified).toBe(0)
    expect(store.getIds()).toEqual(['A'])
  })

  test('does not resurrect an evicted message on the next sync', () => {
    const store = createMessageStore()
    store.sync(input(['A', 'B', 'C']))
    store.evict('A')

    // The live page updates again; A must stay gone
    store.sync(input(['B', 'C', 'D']))
    expect(store.getIds()).toEqual(['B', 'C', 'D'])
  })

  test('keeps an accumulated transcript past the former row cap', () => {
    const store = createMessageStore()
    const ids = Array.from({ length: 170 }, (_, index) => `M${index}`)
    store.sync(input(ids.slice(120)))
    store.sync(input(ids))
    expect(store.getIds()).toEqual(ids)
  })

  test('keeps all loaded segments of a long turn', () => {
    const store = createMessageStore()
    store.sync(segmentedInput([4, 5]))
    const segments = [0, 1, 2, 3, 4, 5]
    store.sync(segmentedInput(segments))
    expect(store.getMessage('streaming-message')?.parts).toEqual(
      segments.map((index) => ({ type: 'text', text: String(index) })),
    )
    expect(store.getMessageMetadata('streaming-message')?.sizeBytes).toBe(
      MESSAGE_PAGE_BUDGET_BYTES * 6,
    )
  })
})
