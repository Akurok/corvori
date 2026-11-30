import { AccountScope } from '@/hooks/account-scope'
import { useMessageWindow } from '@/hooks/chat/message-window'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { WindowMessage } from '@cv/convex/model/chat/queries'
import {
  MESSAGE_PAGE_BUDGET_BYTES,
  MESSAGE_SPLIT_BUDGET_BYTES,
  MESSAGE_WINDOW_BUDGET_BYTES,
  MESSAGE_WINDOW_MAX_ROWS,
} from '@cv/core/const'
import { afterEach, expect, test } from 'bun:test'
import { ConvexProvider } from 'convex/react'
import { StrictMode, act, useLayoutEffect } from 'react'
import { type Root, createRoot } from 'react-dom/client'
import {
  messageWindowClient,
  readMessageWindow,
} from '~/tests/helpers/message-window-client'
import { setupReactDom } from '~/tests/setup/dom'

setupReactDom()
let root: Root | null = null
let view: ReturnType<typeof useMessageWindow>
const sessionId = 'session' as Id<'sessions'>
const makeMessage = (time: number, count = 1): WindowMessage => ({
  _id: `m${time}` as Id<'messages'>,
  _creationTime: time,
  position: String(time).padStart(3, '0'),
  selectedVersion: 1,
  versionCount: 1,
  role: 'assistant',
  status: 'done',
  sessionId,
  sender: { type: 'agent', id: 'agent' as Id<'agents'> },
  senderName: null,
  segments: Array.from({ length: count }, (_, segmentIndex) => ({
    segmentIndex,
    parts: [{ type: 'text', text: `${time}:${segmentIndex}` }],
    sizeBytes: MESSAGE_SPLIT_BUDGET_BYTES,
  })),
  sizeBytes: count * MESSAGE_SPLIT_BUDGET_BYTES,
  hasOlderSegments: false,
  hasNewerSegments: false,
})

const initialHistory = () => [
  makeMessage(1, 4),
  ...Array.from({ length: 12 }, (_, i) => makeMessage(i + 2)),
]
let history = initialHistory()
const createSource = () =>
  messageWindowClient((args) => readMessageWindow(history, args))
let source = createSource()

afterEach(() => {
  act(() => root?.unmount())
  root = null
  history = initialHistory()
  source = createSource()
  document.body.innerHTML = ''
})

function Harness() {
  const window = useMessageWindow(sessionId)
  useLayoutEffect(() => {
    view = window
  }, [window])
  return null
}

async function mount() {
  const element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)
  await act(async () => {
    root!.render(
      <StrictMode>
        <ConvexProvider client={source.client}>
          <AccountScope userId="viewer">
            <Harness />
          </AccountScope>
        </ConvexProvider>
      </StrictMode>,
    )
  })
}

async function settle() {
  for (
    let frame = 0;
    frame < 10 && (view.meta.isLoadingOlder || view.meta.isLoadingNewer);
    frame++
  ) {
    await act(async () => {
      await new Promise(requestAnimationFrame)
    })
  }
  expect(view.meta.isLoadingOlder).toBe(false)
  expect(view.meta.isLoadingNewer).toBe(false)
}

const ids = (): string[] => view.messages.map((message) => message._id)

async function loadOlder() {
  await act(async () => {
    expect(view.controls.extendOlder()).toBe(true)
  })
  await settle()
}

test('prepends bounded pages without evicting newer history', async () => {
  await mount()
  expect(ids()).toEqual(['m12', 'm13'])
  for (let i = 1; i <= 7; i++) {
    await loadOlder()
    expect(view.meta.pageRevision).toBe(i)
    expect(ids().at(-1)).toBe('m13')
    expect(view.meta.canLoadNewer).toBe(false)
  }
  expect(ids()).toEqual(history.map((message) => message._id))
  expect(
    view.messages[0].segments.map(({ segmentIndex }) => segmentIndex),
  ).toEqual([0, 1, 2, 3])
  expect(view.meta.canLoadOlder).toBe(false)
  expect(source.calls[0].budgetBytes).toBe(MESSAGE_PAGE_BUDGET_BYTES)
  expect(
    source.calls.every(
      (call) => call.budgetBytes! <= MESSAGE_WINDOW_BUDGET_BYTES,
    ),
  ).toBe(true)
  expect(
    source.calls.every((call) => call.limit <= MESSAGE_WINDOW_MAX_ROWS),
  ).toBe(true)
})

test('updates loaded ranges and splits a growing live range without losing history', async () => {
  await mount()
  await loadOlder()
  const edited = { ...makeMessage(10), selectedVersion: 2 }
  await act(async () => {
    history = [
      ...history
        .filter((message) => message._id !== 'm11')
        .map((message) => (message._id === edited._id ? edited : message)),
      ...Array.from({ length: 14 }, (_, i) => makeMessage(14 + i)),
    ]
    source.refresh()
  })
  expect(ids()).toEqual(history.slice(9).map(({ _id }) => _id))
  expect(view.messages[0].selectedVersion).toBe(2)
  expect(view.meta.isAtLiveTail).toBe(true)
  expect(
    source.calls.some(({ range }) => range?.upper?.position === '019'),
  ).toBe(true)
  const revision = view.meta.navigationRevision
  await act(async () => view.controls.returnToLatest())
  expect(view.meta.navigationRevision).toBe(revision)
  expect(ids()[0]).toBe('m10')
})

test('keeps a retried turn visible when its first loaded segment belonged to the previous version', async () => {
  history = [...history.slice(0, -1), makeMessage(13, 4)]
  await mount()
  expect(ids()).toEqual(['m13'])
  expect(
    view.messages[0].segments.map(({ segmentIndex }) => segmentIndex),
  ).toEqual([2, 3])

  await act(async () => {
    history = [
      ...history.slice(0, -1),
      { ...makeMessage(13), selectedVersion: 2 },
    ]
    source.refresh()
  })
  expect(ids()).toEqual(['m13'])
  expect(
    view.messages[0].segments.map(({ segmentIndex }) => segmentIndex),
  ).toEqual([0])
  expect(view.messages[0].selectedVersion).toBe(2)
  await loadOlder()
  expect(ids()).toEqual(['m11', 'm12', 'm13'])
})

test('loads both ways from an unloaded seek without replacing the sought range', async () => {
  await mount()
  await act(async () =>
    view.controls.anchorAround({ _id: 'm1', segmentIndex: 2 }),
  )
  expect(
    source.calls.find(({ anchor }) => anchor && 'messageId' in anchor),
  ).toMatchObject({
    anchor: { messageId: 'm1' },
    anchorSegment: 2,
    direction: 'newer',
  })
  const sought = ids()
  expect(sought[0]).toBe('m1')
  expect(view.meta.canLoadNewer).toBe(true)
  await loadOlder()
  expect(
    view.messages[0].segments.map(({ segmentIndex }) => segmentIndex),
  ).toEqual([0, 1, 2, 3])
  await act(async () => {
    expect(view.controls.extendNewer()).toBe(true)
  })
  await settle()
  expect(ids().slice(0, sought.length)).toEqual(sought)
  expect(ids().length).toBeGreaterThan(sought.length)
})

test('ignores an older response that arrives after a history jump', async () => {
  await mount()
  source.defer()
  await act(async () => {
    view.controls.extendOlder()
  })
  expect(view.meta.isLoadingOlder).toBe(true)
  await act(async () =>
    view.controls.anchorAround({ _id: 'm1', segmentIndex: 0 }),
  )
  expect(view.meta.navigationRevision).toBe(1)
  expect(view.meta.isLoadingOlder).toBe(false)
  await act(async () => source.resolve())
  expect(view.meta.pageRevision).toBe(0)
  expect(ids()[0]).toBe('m1')
  expect(ids()).not.toContain('m13')
  await act(async () => view.controls.returnToLatest())
  expect(ids()).toEqual(['m12', 'm13'])
})
