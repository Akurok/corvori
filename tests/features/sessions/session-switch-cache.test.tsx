import { AccountScope } from '@/hooks/account-scope'
import { useMessageWindow } from '@/hooks/chat/message-window'
import { ChatMessagesProvider, useMessageIds, useMessageStore } from '@/hooks/chat/messages'
import { prewarmSession } from '@/hooks/chat/session-prewarm'
import { StreamStoreProvider, useChatStatus } from '@/hooks/chat/stream'
import { initialLiveWindowArgs } from '@/lib/chat/message-window-pages'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { WindowMessage } from '@cv/convex/model/chat/queries'
import { MESSAGE_SPLIT_BUDGET_BYTES } from '@cv/core/const'
import { afterEach, expect, test } from 'bun:test'
import { ConvexQueryCacheProvider } from 'convex-helpers/react/cache'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import { type FunctionReference, getFunctionName } from 'convex/server'
import { act, StrictMode, useEffect, useLayoutEffect } from 'react'
import { createRoot, type Root } from 'react-dom/client'
import { readMessageWindow } from '~/tests/helpers/message-window-client'
import { setupReactDom } from '~/tests/setup/dom'

setupReactDom()

type QueryCall = { name: string; args: Record<string, unknown> }

const SESSION_A = 'sessionA' as Id<'sessions'>
const SESSION_B = 'sessionB' as Id<'sessions'>

function makeMessage(sessionId: Id<'sessions'>, time: number): WindowMessage {
  return {
    _id: `${sessionId}:m${time}` as Id<'messages'>,
    _creationTime: time,
    position: String(time).padStart(3, '0'),
    selectedVersion: 1,
    versionCount: 1,
    role: 'assistant',
    status: 'done',
    sessionId,
    sender: { type: 'agent', id: 'agent' as Id<'agents'> },
    senderName: null,
    segments: [
      {
        segmentIndex: 0,
        parts: [{ type: 'text', text: `${sessionId}:${time}` }],
        sizeBytes: MESSAGE_SPLIT_BUDGET_BYTES,
      },
    ],
    sizeBytes: MESSAGE_SPLIT_BUDGET_BYTES,
    hasOlderSegments: false,
    hasNewerSegments: false,
  }
}

/** Simulates Convex subscription retention and local cache reads. */
function createCachingClient(
  histories: Record<string, WindowMessage[]>,
  options: { pendingSessionsGet?: boolean } = {},
) {
  const activeRefs = new Map<string, number>()
  const cache = new Map<string, unknown>()
  const calls: QueryCall[] = []
  const prewarmed: QueryCall[] = []
  const listeners = new Set<() => void>()

  const resolve = (name: string, args: Record<string, unknown>) => {
    if (name === 'sessions:get') {
      return options.pendingSessionsGet ? undefined : { _id: args.sessionId }
    }
    if (name === 'chat:messagesWindow') {
      const history = histories[String(args.sessionId)] ?? []
      return readMessageWindow(
        history,
        args as Parameters<typeof readMessageWindow>[1],
      )
    }
    if (name === 'chat:processingMessageSegments') return []
    if (name === 'chat:getActiveStream') return null
    if (name === 'settings:get') return null
    return null
  }

  const client = {
    watchQuery(
      reference: FunctionReference<'query'>,
      args: Record<string, unknown>,
    ) {
      const name = getFunctionName(reference)
      const key = `${name}:${JSON.stringify(args)}`
      return {
        onUpdate(callback: () => void) {
          listeners.add(callback)
          const count = activeRefs.get(key) ?? 0
          activeRefs.set(key, count + 1)
          if (count === 0) {
            calls.push({ name, args })
            cache.set(key, resolve(name, args))
          }
          return () => {
            listeners.delete(callback)
            const next = (activeRefs.get(key) ?? 1) - 1
            if (next <= 0) {
              activeRefs.delete(key)
              cache.delete(key)
            } else {
              activeRefs.set(key, next)
            }
          }
        },
        localQueryResult() {
          return cache.get(key)
        },
        localQueryLogs: () => [],
        journal: () => undefined,
      }
    },
    prewarmQuery({
      query,
      args,
    }: {
      query: FunctionReference<'query'>
      args?: Record<string, unknown>
    }) {
      prewarmed.push({ name: getFunctionName(query), args: args ?? {} })
    },
  } as unknown as ConvexReactClient

  return {
    client,
    calls,
    prewarmed,
    evictAll() {
      activeRefs.clear()
      cache.clear()
    },
  }
}

let root: Root | null = null

afterEach(() => {
  act(() => root?.unmount())
  root = null
  window.location.href = 'http://localhost/'
  document.body.innerHTML = ''
})

const messageIds = (view: ReturnType<typeof useMessageWindow>): string[] =>
  view.messages.map((m) => m._id)

test('returning to a cached session reuses warm pages with zero bootstrap or refetch', async () => {
  const source = createCachingClient({
    [SESSION_A]: Array.from({ length: 6 }, (_, i) => makeMessage(SESSION_A, i + 1)),
    [SESSION_B]: Array.from({ length: 4 }, (_, i) => makeMessage(SESSION_B, i + 1)),
  })
  let view!: ReturnType<typeof useMessageWindow>

  function WindowHarness({ sessionId }: { sessionId: Id<'sessions'> }) {
    const window = useMessageWindow(sessionId)
    useLayoutEffect(() => {
      view = window
    }, [window])
    return null
  }

  const element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)

  const renderSession = async (sessionId: Id<'sessions'>) => {
    await act(async () => {
      root!.render(
        <StrictMode>
          <ConvexProvider client={source.client}>
            <ConvexQueryCacheProvider expiration={60_000}>
              <AccountScope userId='viewer'>
                <WindowHarness key={sessionId} sessionId={sessionId} />
              </AccountScope>
            </ConvexQueryCacheProvider>
          </ConvexProvider>
        </StrictMode>,
      )
    })
  }

  await renderSession(SESSION_A)
  expect(messageIds(view)).toEqual([
    `${SESSION_A}:m5`,
    `${SESSION_A}:m6`,
  ])

  await act(async () => {
    expect(view.controls.extendOlder()).toBe(true)
  })
  await act(async () => {
    await new Promise(requestAnimationFrame)
  })
  expect(messageIds(view)).toEqual([
    `${SESSION_A}:m3`,
    `${SESSION_A}:m4`,
    `${SESSION_A}:m5`,
    `${SESSION_A}:m6`,
  ])

  // Switch away to session B, unmounting session A
  await renderSession(SESSION_B)
  expect(messageIds(view)).toEqual([
    `${SESSION_B}:m3`,
    `${SESSION_B}:m4`,
  ])

  const callsBeforeReturn = source.calls.length

  // Switch back to session A: zero new queries and previously loaded pages remain intact
  await renderSession(SESSION_A)
  expect(source.calls.length).toBe(callsBeforeReturn)
  expect(view.meta.isLoadingFirstPage).toBe(false)
  expect(messageIds(view)).toEqual([
    `${SESSION_A}:m3`,
    `${SESSION_A}:m4`,
    `${SESSION_A}:m5`,
    `${SESSION_A}:m6`,
  ])
})

test('falls back cleanly to fresh bootstrap after cache eviction', async () => {
  const source = createCachingClient({
    [SESSION_A]: Array.from({ length: 5 }, (_, i) => makeMessage(SESSION_A, i + 1)),
    [SESSION_B]: Array.from({ length: 3 }, (_, i) => makeMessage(SESSION_B, i + 1)),
  })
  let view!: ReturnType<typeof useMessageWindow>

  function WindowHarness({ sessionId }: { sessionId: Id<'sessions'> }) {
    const window = useMessageWindow(sessionId)
    useLayoutEffect(() => {
      view = window
    }, [window])
    return null
  }

  const element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)

  const renderSession = async (sessionId: Id<'sessions'>) => {
    await act(async () => {
      root!.render(
        <ConvexProvider client={source.client}>
          <ConvexQueryCacheProvider expiration={60_000}>
            <AccountScope userId='viewer'>
              <WindowHarness key={sessionId} sessionId={sessionId} />
            </AccountScope>
          </ConvexQueryCacheProvider>
        </ConvexProvider>,
      )
    })
  }

  await renderSession(SESSION_A)
  await renderSession(SESSION_B)
  source.evictAll()

  const callsBeforeReturn = source.calls.length
  await renderSession(SESSION_A)
  const newWindowCalls = source.calls
    .slice(callsBeforeReturn)
    .filter((call) => call.name === 'chat:messagesWindow')
  expect(newWindowCalls.length).toBeGreaterThan(0)
  expect(newWindowCalls[0].args.range).toBeUndefined()
  expect(messageIds(view)).toEqual([
    `${SESSION_A}:m4`,
    `${SESSION_A}:m5`,
  ])
})

test('fires message window and active stream queries immediately without waiting for sessions.get', async () => {
  window.location.href = `http://localhost/?id=${SESSION_A}`
  const source = createCachingClient(
    { [SESSION_A]: [makeMessage(SESSION_A, 1)] },
    { pendingSessionsGet: true },
  )

  const element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)

  await act(async () => {
    root!.render(
      <ConvexProvider client={source.client}>
        <ConvexQueryCacheProvider expiration={60_000}>
          <AccountScope userId='viewer'>
            <ChatMessagesProvider>
              <StreamStoreProvider>
                <div />
              </StreamStoreProvider>
            </ChatMessagesProvider>
          </AccountScope>
        </ConvexQueryCacheProvider>
      </ConvexProvider>,
    )
  })

  const queriedNames = new Set(source.calls.map((call) => call.name))
  expect(queriedNames.has('chat:messagesWindow')).toBe(true)
  expect(queriedNames.has('chat:processingMessageSegments')).toBe(true)
  expect(queriedNames.has('chat:getActiveStream')).toBe(true)
})

test('prewarmSession warms cold session queries once and deduplicates rapid repeats', () => {
  const source = createCachingClient({})
  const agentId = 'agent1' as Id<'agents'>

  prewarmSession(source.client, 'viewer', SESSION_A, agentId)
  const names = source.prewarmed.map((entry) => entry.name)
  expect(names).toContain('sessions:get')
  expect(names).toContain('chat:messagesWindow')
  expect(names).toContain('chat:processingMessageSegments')
  expect(names).toContain('chat:getActiveStream')
  expect(names).toContain('sessions:getState')
  expect(names).toContain('sessions:getMode')
  expect(names).toContain('sessionAgents:list')
  expect(names).toContain('userSessions:mine')
  expect(names).toContain('agents:get')

  const windowWarm = source.prewarmed.find(
    (entry) => entry.name === 'chat:messagesWindow',
  )
  expect(windowWarm?.args).toEqual(initialLiveWindowArgs(SESSION_A))

  const countAfterFirst = source.prewarmed.length
  prewarmSession(source.client, 'viewer', SESSION_A, agentId)
  expect(source.prewarmed.length).toBe(countAfterFirst)
})

test('mounted providers scope message and stream stores across session switches without leaking state', async () => {
  window.location.href = `http://localhost/?id=${SESSION_A}`
  const source = createCachingClient({
    [SESSION_A]: [makeMessage(SESSION_A, 1), makeMessage(SESSION_A, 2)],
    [SESSION_B]: [makeMessage(SESSION_B, 1)],
  })

  let composerMounts = 0
  let unmountedIds: string[] = []
  const firstRenderIds: Record<string, string[]> = {}
  let latestIds: string[] = []
  let latestStatus = ''

  function PersistentChild() {
    useEffect(() => {
      composerMounts++
    }, [])
    latestIds = useMessageIds()
    latestStatus = useChatStatus()
    return null
  }

  function KeyedTranscript({ sessionId }: { sessionId: string }) {
    const store = useMessageStore()
    const ids = useMessageIds()
    if (!(sessionId in firstRenderIds)) firstRenderIds[sessionId] = ids
    useLayoutEffect(() => () => {
      unmountedIds = store.getIds()
    }, [store])
    return null
  }

  const element = document.createElement('div')
  document.body.append(element)
  root = createRoot(element)

  const renderFor = async (sessionId: Id<'sessions'>) => {
    await act(async () => {
      window.history.pushState(null, '', `/?id=${sessionId}`)
      root!.render(
        <ConvexProvider client={source.client}>
          <ConvexQueryCacheProvider expiration={60_000}>
            <AccountScope userId='viewer'>
              <ChatMessagesProvider>
                <StreamStoreProvider>
                  <PersistentChild />
                  <KeyedTranscript key={sessionId} sessionId={sessionId} />
                </StreamStoreProvider>
              </ChatMessagesProvider>
            </AccountScope>
          </ConvexQueryCacheProvider>
        </ConvexProvider>,
      )
    })
  }

  await renderFor(SESSION_A)
  expect(composerMounts).toBe(1)
  expect(latestIds).toEqual([`${SESSION_A}:m1`, `${SESSION_A}:m2`])
  expect(latestStatus).toBe('ready')

  await renderFor(SESSION_B)
  expect(composerMounts).toBe(1)
  // Leaving transcript still saw session A's store during layout unmount cleanup.
  expect(unmountedIds).toEqual([`${SESSION_A}:m1`, `${SESSION_A}:m2`])
  // New session never saw session A's messages on its first render.
  expect(firstRenderIds[SESSION_B]).not.toContain(`${SESSION_A}:m1`)
  expect(latestIds).toEqual([`${SESSION_B}:m1`])

  // Returning to warm session A populates its cached messages on render 1.
  delete firstRenderIds[SESSION_A]
  await renderFor(SESSION_A)
  expect(composerMounts).toBe(1)
  expect(firstRenderIds[SESSION_A]).toEqual([
    `${SESSION_A}:m1`,
    `${SESSION_A}:m2`,
  ])
})
