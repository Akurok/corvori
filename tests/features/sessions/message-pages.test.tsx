import { useMessagePages } from '@/hooks/chat/message-list/message-pages'
import { createMessageStore, type MessageWindowMetadata } from '@/lib/chat/message-store'
import type { PageDirection } from '@/lib/chat/page-content'
import { projectWorkRows } from '@/lib/chat/work-rows'
import { ScrollCoordinator } from '@/lib/scroll-coordinator'
import { afterEach, expect, mock, test } from 'bun:test'
import { act, StrictMode, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { entry, syncPage } from '~/tests/helpers/older-pages'
import { text, tool } from '~/tests/helpers/work-layout'
import { setupReactDom } from '~/tests/setup/dom'

setupReactDom()
let root: Root | null = null
let store = createMessageStore()
let coordinator = new ScrollCoordinator()
let sessionId = 'session'
let revision = 0
let view: ReturnType<typeof useMessagePages>
const requestOlder = mock(() => true)
const requestNewer = mock(() => true)
const started = mock(() => {})
const cancelled = mock(() => {})

afterEach(() => {
  act(() => root?.unmount())
  root = null
  document.body.innerHTML = ''
  store = createMessageStore()
  coordinator = new ScrollCoordinator()
  sessionId = 'session'
  revision = 0
  requestOlder.mockClear()
  requestNewer.mockClear()
  started.mockClear()
  cancelled.mockClear()
})

function Harness() {
  const rows = projectWorkRows(store.getRows(), {
    open: new Set(),
    jobs: [],
    getMessage: store.getMessage,
    getMetadata: store.getMessageMetadata,
  })
  const result = useMessagePages({
    sessionId,
    rows,
    store,
    coordinator,
    meta: store.getWindowMetadata(),
    extendOlder: requestOlder,
    extendNewer: requestNewer,
    onStart: started,
    onCancel: cancelled,
  })
  useLayoutEffect(() => {
    view = result
  }, [result])
  return null
}

async function renderPage(
  entries: ReturnType<typeof entry>[],
  meta: Partial<MessageWindowMetadata> = {},
) {
  syncPage(store, entries, { pageRevision: revision, ...meta })
  if (!root) {
    const element = document.createElement('div')
    document.body.append(element)
    root = createRoot(element)
  }
  await act(async () => {
    root!.render(
      <StrictMode>
        <Harness />
      </StrictMode>,
    )
  })
}

async function start(direction: PageDirection = 'older') {
  await renderPage([entry(5, [text('existing text')])])
  await act(async () => {
    view.load(direction)
    view.load('older')
    view.load('newer')
  })
  expect(requestOlder).toHaveBeenCalledTimes(direction === 'older' ? 1 : 0)
  expect(requestNewer).toHaveBeenCalledTimes(direction === 'newer' ? 1 : 0)
  expect(started).toHaveBeenCalledTimes(1)
  expect(view.direction).toBe(direction)
}

async function resolve(
  entries: ReturnType<typeof entry>[],
  meta: Partial<MessageWindowMetadata> = {},
) {
  revision++
  await renderPage(entries, meta)
}

test.each(['older', 'newer'] as const)(
  'one action continues across collapsed %s pages and stops at new visible content',
  async (direction) => {
    const request = direction === 'older' ? requestOlder : requestNewer
    const step = direction === 'older' ? -1 : 1
    await start(direction)
    await resolve([
      entry(5 + step, [tool('shell', 'a')]),
      entry(5, [text('existing text')]),
    ])
    expect(view.direction).toBe(direction)
    await resolve([entry(5 + step * 2, [tool('read_file', 'b')])])
    expect(request).toHaveBeenCalledTimes(3)
    await resolve([entry(5 + step * 3, [text('new body content')])])
    expect(view.direction).toBeNull()
    expect(request).toHaveBeenCalledTimes(3)
  },
)

test('stops if the requested edge cannot advance', async () => {
  await start()
  await resolve([entry(5, [text('existing text')])])
  expect(requestOlder).toHaveBeenCalledTimes(1)
  expect(view.direction).toBeNull()
})

test('stops at exhaustion even when only collapsed work was loaded', async () => {
  await start()
  await resolve([entry(1, [tool('shell', 'a')])], { canLoadOlder: false })
  expect(view.direction).toBeNull()
  expect(requestOlder).toHaveBeenCalledTimes(1)
})

test('live updates and pending requests do not trigger extra loads', async () => {
  await start()
  await renderPage([entry(5, [text('updated text')])])
  await renderPage([entry(4, [tool('shell', 'a')])], { isLoadingOlder: true })
  expect(requestOlder).toHaveBeenCalledTimes(1)
  await resolve([entry(4, [tool('shell', 'a')])])
  expect(requestOlder).toHaveBeenCalledTimes(2)
})

test.each([
  'session',
  'navigation',
  'version',
  'wheel',
  'pointerdown',
  'checkpoint',
])('cancels on %s and ignores stale completions', async (reason) => {
  await start()
  const entries = [entry(5, [text('existing text')])]
  const meta: Partial<MessageWindowMetadata> = {}
  if (reason === 'session') sessionId = 'other'
  if (reason === 'navigation') meta.navigationRevision = 1
  if (reason === 'version') entries[0].record.selectedVersion = 2
  if (reason === 'checkpoint') coordinator.interrupt()
  if (reason === 'wheel' || reason === 'pointerdown') {
    await act(async () => {
      window.dispatchEvent(new Event(reason))
    })
  }
  await renderPage(entries, meta)
  expect(view.direction).toBeNull()
  expect(cancelled).toHaveBeenCalledTimes(1)
  await resolve([entry(4, [tool('shell', 'a')])], meta)
  expect(requestOlder).toHaveBeenCalledTimes(1)
})
