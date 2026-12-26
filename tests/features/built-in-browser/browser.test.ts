import { nextTabAfterClose, resolveSelectedTab, visibleBrowserTabs } from '@/components/chat/browser/browser-tabs'
import { browserPoint, connectBrowser, defaultReconnectDelay } from '@/components/chat/browser/connection'
import { toolRememberOption } from '@cv/convex/lib/tool/approvalPolicy'
import { rememberApproval } from '@cv/convex/model/chat/approvalMemory'
import { transcriptParts } from '@cv/convex/model/chat/transcriptParts'
import { browserAccess, change } from '@cv/convex/model/session/browser'
import { getApprovals, removeApproval } from '@cv/convex/model/session/state'
import { createBrowserTool } from '@cv/convex/model/tool/browser'
import { browserOrigin, type BrowserState, viewerInput } from '@cv/core/browser'
import type { Emit } from '@cv/core/browser-engine'
import { Navigation } from '@cv/sidecar/browser/navigation'
import { checkAddress } from '@cv/sidecar/browser/network'
import { playwrightPage } from '@cv/sidecar/browser/page'
import type { Profiles } from '@cv/sidecar/browser/profiles'
import { BrowserSession } from '@cv/sidecar/browser/session'
import { TabStore } from '@cv/sidecar/browser/storage'
import type { Viewer } from '@cv/sidecar/browser/stream'
import { Tab } from '@cv/sidecar/browser/tab'
import { expect, test } from 'bun:test'
import { randomUUID } from 'node:crypto'
import { once } from 'node:events'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { type WebSocket as WsSocket, WebSocketServer } from 'ws'
import { fakeCtx } from '~/tests/setup/subagents'

test('browser membership grants are scoped to a session and invalidate live access', async () => {
  const sessionId = 'session' as never
  const userId = 'user_2' as never
  const member = { _id: 'member', userId, role: 'member', sessionId }
  const owner = { _id: 'owner', userId: 'user_1', role: 'owner', sessionId }
  const { ctx, scheduled } = fakeCtx({
    docs: [member, owner, { _id: userId, role: 'user' }],
    membershipsBySession: { [sessionId]: [member, owner] },
  })
  const user = { _id: userId, role: 'user' as const }
  expect(await browserAccess(ctx, sessionId, user)).toBe('none')
  expect(await browserAccess(ctx, sessionId, { ...user, role: 'admin' })).toBe('control')
  expect(await browserAccess(ctx, 'other' as never, { ...user, role: 'admin' })).toBe(
    'none',
  )
  for (const access of ['view', 'control', 'none'] as const) {
    await change(ctx, { sessionId, userId, access })
    expect(await browserAccess(ctx, sessionId, user)).toBe(access)
    expect(scheduled.at(-1)?.args[2]).toEqual({ sessionId, userId })
  }
})

test('agent approvals share only loopback aliases and recheck at execution', async () => {
  const url = 'http://localhost:3000/page'
  const input = { action: 'navigate' as const, url }
  const sessionId = 'session' as never
  let sites = ['http://localhost:3000']
  const browser = await createBrowserTool({
    sessionId,
    ownerId: sessionId,
    workspaceId: sessionId,
    approvals: async () => ({ sites }),
  })
  const approval = browser.needsApproval
  if (typeof approval !== 'function') throw new Error('Missing approval gate')
  const options = { toolCallId: 'call', messages: [], context: {} }
  expect(await approval(input, options)).toBe(false)
  for (const host of ['127.0.0.1', '[::1]']) {
    expect(await approval({ ...input, url: 'http://' + host + ':3000/next' }, options))
      .toBe(false)
  }
  expect(await approval({ ...input, url: 'http://localhost.example:3000' }, options))
    .toBe(true)
  expect(await approval({ ...input, url: 'https://localhost:3000' }, options)).toBe(true)
  expect(await approval({ ...input, url: 'http://localhost:3001' }, options)).toBe(true)
  sites = []
  expect(await approval(input, options)).toBe(true)
  const grant = toolRememberOption({ toolName: 'browser', input, hold: null })
  expect(grant?.details.values).toEqual(['http://localhost:3000'])
  await expect(browser.execute!(input, options)).rejects.toThrow('requires approval')
})

test('remembering and revoking a local site includes legacy aliases', async () => {
  const sessionId = 'session' as never
  const session = { _id: sessionId }
  const state = {
    _id: 'state',
    sessionId,
    toolApprovals: {
      sites: ['http://127.0.0.1:3000', 'http://[::1]:3000', 'http://localhost:3001'],
    },
  }
  const { ctx } = fakeCtx({ docs: [session, state], sessionStates: [state] })
  const sites = async () => (await getApprovals(ctx, sessionId)).sites
  expect(await sites()).toEqual(['http://localhost:3000', 'http://localhost:3001'])
  await removeApproval(ctx, { sessionId, list: 'sites', value: 'http://localhost:3000' })
  expect(await sites()).toEqual(['http://localhost:3001'])
  for (const host of ['127.0.0.1', 'localhost']) {
    const input = { action: 'navigate', url: 'http://' + host + ':3000/page' }
    await rememberApproval(ctx, session as never, { toolName: 'browser', input },
      'patterns')
  }
  expect(state.toolApprovals.sites).toEqual([
    'http://localhost:3001',
    'http://localhost:3000',
  ])
})

test('browser output references and typed data stay out of shared transcript views', () => {
  const part = {
    type: 'tool-browser',
    state: 'output-available',
    input: { action: 'type', text: 'private' },
    output: { id: 'reference' },
  }
  const [view] = transcriptParts({ parts: [part] })
  expect(view).toMatchObject({ input: { action: 'type' } })
  expect((view as typeof part).input.text).toBeUndefined()
  expect((view as typeof part).output).toBeUndefined()
})

test('only HTTP sites and explicitly selected loopback apps are reachable', () => {
  expect(browserOrigin({ url: 'file:///tmp/test' })).toBeUndefined()
  expect(browserOrigin({ url: 'https://user@example.com' })).toBeUndefined()
  expect(viewerInput.safeParse({ action: 'navigate', url: 'javascript:void(0)' }).success)
    .toBe(false)
  for (const address of [
    '127.0.0.1',
    '::1',
    '::ffff:127.0.0.1',
    '169.254.169.254',
    '10.1.1.1',
    'fc00::1',
  ]) {
    expect(() => checkAddress(address, false, 3000)).toThrow()
  }
  expect(() => checkAddress('127.0.0.1', true, 3210)).toThrow()
  expect(() => checkAddress('127.0.0.1', true, 3000)).not.toThrow()
})

test('pointer mapping ignores margins around a scaled browser stream', () => {
  const rect = { left: 10, top: 15, width: 800, height: 400 } as DOMRect
  const state = { width: 400, height: 800, url: '', controller: 'you' as const }
  expect(browserPoint(410, 215, rect, state)).toEqual({ x: 200, y: 400 })
  expect(browserPoint(220, 215, rect, state)).toBeUndefined()
})

test('only the current turn can hydrate browser images into model input', async () => {
  const { buildProviderHistory } = await import('@cv/convex/model/stream/history')
  const { providerDataWithWorkspace, SELF, USER, stored } = await import(
    '~/tests/helpers/provider-history'
  )
  const calls: unknown[] = []
  const server = Bun.serve({
    port: 0,
    hostname: '127.0.0.1',
    async fetch(req) {
      calls.push(await req.json())
      if (new URL(req.url).pathname === '/browser/agent') {
        return Response.json({ id: 'ref-output' })
      }
      return Response.json({ text: 'page observation', image: 'YWJj' })
    },
  })
  const prior = process.env.SIDECAR_URL
  const secret = process.env.SIDECAR_SECRET
  process.env.SIDECAR_URL = 'http://127.0.0.1:' + server.port
  process.env.SIDECAR_SECRET = 'fixture'
  try {
    const { getEnabledTools } = await import('@cv/convex/model/tool/build')
    const data: Parameters<typeof buildProviderHistory>[1] = providerDataWithWorkspace()
    const { browser } = await getEnabledTools({ names: ['browser'] }, data.session, null,
      {
        agentId: SELF,
        invokedBy: USER,
        messageId: data.stream.state.processingMessageId,
      })
    const ref = await browser.execute!({ action: 'screenshot' }, {
      toolCallId: 'output',
      messages: [],
      context: {},
    })
    expect(ref).toEqual({ id: 'ref-output' })
    expect(calls.shift()).toMatchObject({
      sessionId: 'session_1',
      agentId: SELF,
      userId: USER,
      owner: 'output',
    })
    const row = (id: string) => ({
      ...stored({ type: 'agent', id: SELF }, 'assistant'),
      _id: id as never,
      parts: [
        {
          type: 'tool-browser' as const,
          toolCallId: id,
          state: 'output-available' as const,
          input: id === 'output'
            ? { action: 'screenshot' }
            : { action: 'type', text: 'private input' },
          output: id === 'output' ? ref : { id: 'ref-previous' },
        },
      ],
    })
    const history = () => buildProviderHistory({} as never, data, [], {
      toolNames: ['browser'],
      historyRows: [row('previous'), row('output')],
    })
    const result = await history()
    expect(calls).toEqual([{
      sessionId: 'session_1',
      owner: 'output',
      agentId: SELF,
      key: 'ref-output',
    }])
    expect(JSON.stringify(result)).not.toContain('private input')
    expect(JSON.stringify(result)).toContain('image/jpeg')
    expect(JSON.stringify(result)).toContain('page observation')
    data.stream.omitActiveMedia = true
    const withoutImages = await history()
    expect(JSON.stringify(withoutImages)).not.toContain('image/jpeg')
  } finally {
    server.stop(true)
    if (prior === undefined) delete process.env.SIDECAR_URL
    else process.env.SIDECAR_URL = prior
    if (secret === undefined) delete process.env.SIDECAR_SECRET
    else process.env.SIDECAR_SECRET = secret
  }
})

test('viewport resizes preserve document revision while navigations bump it', async () => {
  let emit: Emit | undefined
  const profiles = {
    create: async (_url: URL, listener: Emit) => {
      emit = listener
      return async () => undefined
    },
  } as unknown as Profiles
  const tab = new Tab(
    { id: randomUUID(), url: 'https://example.test/', title: '' },
    profiles,
    () => {},
  )
  await tab.navigate('https://example.test/', true, () => {})
  const before = tab.revision
  emit!({ kind: 'viewport', width: 571, height: 700 })
  expect(tab.size).toEqual({ width: 571, height: 700 })
  expect(tab.revision).toBe(before)
  emit!({ kind: 'document', documentId: 1, url: 'https://example.test/next' })
  expect(tab.revision).toBe(before + 1)
  await tab.close()
})

test('reordering browser tabs persists order and requires control access', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'browser-reorder-'))
  const previous = process.env.CHAT_DATA_DIR
  process.env.CHAT_DATA_DIR = dir
  const first = randomUUID()
  const second = randomUUID()
  const third = randomUUID()
  try {
    new TabStore('session').save([
      { id: first, url: 'https://one.example/', title: '' },
      { id: second, url: 'https://two.example/', title: '' },
      { id: third, url: 'https://three.example/', title: '' },
    ])
    const session = new BrowserSession('session')
    const states: BrowserState[] = []
    const makeViewer = (access: 'view' | 'control'): Viewer => ({
      sessionId: 'session',
      userId: access,
      access,
      admin: access === 'control',
      highDensity: false,
      socket: {
        readyState: 1,
        bufferedAmount: 0,
        send: (data: string) => {
          states.push(JSON.parse(data))
        },
        close: () => {},
      } as unknown as Viewer['socket'],
    })
    const spectator = makeViewer('view')
    const controller = makeViewer('control')
    session.attach(spectator)
    session.attach(controller)

    await session.input(spectator, { action: 'reorder', tabId: third, index: 0 })
    expect(states.at(-1)?.tabs.map(t => t.id)).toEqual([first, second, third])

    await session.input(controller, { action: 'reorder', tabId: third, index: 0 })
    expect(states.at(-1)?.tabs.map(t => t.id)).toEqual([third, first, second])
    await session.shutdown()

    expect(new TabStore('session').load().map(t => t.id)).toEqual([third, first, second])
  } finally {
    if (previous === undefined) delete process.env.CHAT_DATA_DIR
    else process.env.CHAT_DATA_DIR = previous
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('tab selection intent avoids transient Session fallback while switching from New tab', () => {
  const tabs = [
    { id: 'tab-1', url: 'http://127.0.0.1:8090/', title: 'App' },
    { id: 'tab-2', url: 'https://example.test/', title: 'Example' },
  ]
  // Switching from New tab (serverSelected=undefined) to an existing tab stays on that tab.
  expect(
    resolveSelectedTab(true, undefined, tabs, { base: undefined, target: 'tab-1' }),
  ).toBe('tab-1')
  expect(
    resolveSelectedTab(true, 'tab-1', tabs, { base: undefined, target: 'tab-1' }),
  ).toBe('tab-1')

  // Opening New tab from an existing tab stays on New tab through server ack until a new tab opens.
  expect(
    resolveSelectedTab(true, 'tab-1', tabs, { base: 'tab-1', target: 'new' }),
  ).toBe('new')
  expect(
    resolveSelectedTab(true, undefined, tabs, { base: 'tab-1', target: 'new' }),
  ).toBe('new')
  expect(
    resolveSelectedTab(true, 'tab-2', tabs, { base: 'tab-1', target: 'new' }),
  ).toBe('tab-2')

  // Switching to Session from a tab or dropping a closed target resolves cleanly.
  expect(
    resolveSelectedTab(true, 'tab-1', tabs, { base: 'tab-1', target: 'session' }),
  ).toBe('session')
  expect(
    resolveSelectedTab(true, undefined, tabs, { base: undefined, target: 'closed' }),
  ).toBe('session')
  expect(
    resolveSelectedTab(false, undefined, tabs, { base: undefined, target: 'new' }),
  ).toBe('session')
})

test('closing a tab selects its left neighbor and closing the last tab opens New tab', async () => {
  const tabA = { id: randomUUID(), url: 'https://a.example/', title: 'A' }
  const tabB = { id: randomUUID(), url: 'https://b.example/', title: 'B' }
  const tabC = { id: randomUUID(), url: 'https://c.example/', title: 'C' }
  const tabs = [tabA, tabB, tabC]

  // Client close-target resolution: left neighbor, next tab if first, 'new' if last.
  expect(nextTabAfterClose(tabs, tabC.id)).toBe(tabB.id)
  expect(nextTabAfterClose(tabs, tabB.id)).toBe(tabA.id)
  expect(nextTabAfterClose(tabs, tabA.id)).toBe(tabB.id)
  expect(nextTabAfterClose([tabA], tabA.id)).toBe('new')

  // Closing the last active tab hides it immediately and stays on New tab through server ack.
  const closeLastIntent = { base: tabA.id, target: 'new' }
  expect(visibleBrowserTabs(true, [tabA], [tabA.id])).toEqual([])
  expect(resolveSelectedTab(true, tabA.id, [], closeLastIntent)).toBe('new')
  expect(resolveSelectedTab(true, undefined, [], closeLastIntent)).toBe('new')

  // Rapidly closing two tabs keeps selection on the remaining neighbor across intermediate acks.
  const remaining = visibleBrowserTabs(true, [tabA, tabB], [tabC.id, tabB.id])
  expect(remaining).toEqual([tabA])
  expect(
    resolveSelectedTab(true, tabB.id, remaining, { base: tabC.id, target: tabA.id }),
  ).toBe(tabA.id)

  // Sidecar selects the left neighbor on close, next tab if first, and clears when empty.
  const tabD = { id: randomUUID(), url: 'https://d.example/', title: 'D' }
  const dir = mkdtempSync(join(tmpdir(), 'browser-close-'))
  const previous = process.env.CHAT_DATA_DIR
  process.env.CHAT_DATA_DIR = dir
  try {
    new TabStore('session').save([tabA, tabB, tabC, tabD])
    const session = new BrowserSession('session')
    const states: BrowserState[] = []
    const viewer: Viewer = {
      sessionId: 'session',
      userId: 'owner',
      access: 'control',
      admin: true,
      hidden: true,
      highDensity: false,
      socket: {
        readyState: 1,
        bufferedAmount: 0,
        send: (data: string) => {
          states.push(JSON.parse(data))
        },
        close: () => {},
      } as unknown as Viewer['socket'],
    }
    session.attach(viewer)

    // Closing an inactive tab leaves the current selection untouched.
    viewer.selected = tabC.id
    await session.input(viewer, { action: 'close', tabId: tabD.id })
    expect(states.at(-1)?.selected).toBe(tabC.id)
    expect(states.at(-1)?.tabs.map(t => t.id)).toEqual([tabA.id, tabB.id, tabC.id])

    // Closing an active tab moves to the tab on its left.
    await session.input(viewer, { action: 'close', tabId: tabC.id })
    expect(states.at(-1)?.selected).toBe(tabB.id)
    expect(states.at(-1)?.tabs.map(t => t.id)).toEqual([tabA.id, tabB.id])

    // Closing the leftmost active tab moves to the next remaining tab.
    viewer.selected = tabA.id
    await session.input(viewer, { action: 'close', tabId: tabA.id })
    expect(states.at(-1)?.selected).toBe(tabB.id)
    expect(states.at(-1)?.tabs.map(t => t.id)).toEqual([tabB.id])

    // Closing the last remaining tab clears server selection (client enters New tab).
    await session.input(viewer, { action: 'close', tabId: tabB.id })
    expect(states.at(-1)?.selected).toBeUndefined()
    expect(states.at(-1)?.tabs).toEqual([])
    await session.shutdown()
  } finally {
    if (previous === undefined) delete process.env.CHAT_DATA_DIR
    else process.env.CHAT_DATA_DIR = previous
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('web viewport resize updates sleeping and live tabs without fighting native viewers', async () => {
  let emit: Emit | undefined
  const createdSizes: Array<{ width: number; height: number }> = []
  const commands: unknown[] = []
  const profiles = {
    create: async (
      _url: URL,
      listener: Emit,
      size: { width: number; height: number },
    ) => {
      emit = listener
      createdSizes.push(size)
      return async (command: { kind: string; width?: number; height?: number }) => {
        commands.push(command)
        if (command.kind === 'resize') {
          listener({ kind: 'viewport', width: command.width!, height: command.height! })
        }
      }
    },
  } as unknown as Profiles
  const tab = new Tab(
    { id: randomUUID(), url: 'https://example.test/', title: '' },
    profiles,
    () => {},
  )

  // Resizing before launch stores the pane size so the engine launches at it directly.
  await tab.resize({ width: 540, height: 820 })
  expect(tab.size).toEqual({ width: 540, height: 820 })
  await tab.navigate('https://example.test/', true, () => {})
  expect(createdSizes).toEqual([{ width: 540, height: 820 }])

  // Resizing a live tab forwards the resize command and updates state via viewport event.
  await tab.resize({ width: 760, height: 900 })
  expect(commands).toContainEqual({ kind: 'resize', width: 760, height: 900 })
  expect(tab.size).toEqual({ width: 760, height: 900 })

  // A native viewer owns the viewport while attached; web resize is ignored.
  const nativeViewer: Viewer = {
    sessionId: 'session',
    userId: 'native',
    access: 'control',
    admin: true,
    highDensity: false,
    native: randomUUID(),
    socket: {
      readyState: 1,
      bufferedAmount: 0,
      send: () => {},
      close: () => {},
    } as unknown as Viewer['socket'],
  }
  tab.attach(nativeViewer)
  await tab.resize({ width: 420, height: 600 })
  expect(tab.size).toEqual({ width: 760, height: 900 })
  expect(emit).toBeDefined()
  await tab.close()

  // Session-level resize requires control access, non-native visible viewer, and matching tab.
  const dir = mkdtempSync(join(tmpdir(), 'browser-resize-'))
  const previous = process.env.CHAT_DATA_DIR
  process.env.CHAT_DATA_DIR = dir
  const tabId = randomUUID()
  try {
    new TabStore('session').save([{ id: tabId, url: 'https://example.test/', title: '' }])
    const session = new BrowserSession('session')
    const states: BrowserState[] = []
    const makeViewer = (access: 'view' | 'control', extra?: Partial<Viewer>): Viewer => ({
      sessionId: 'session',
      userId: access,
      access,
      admin: access === 'control',
      highDensity: false,
      selected: tabId,
      socket: {
        readyState: 1,
        bufferedAmount: 0,
        send: (data: string) => {
          states.push(JSON.parse(data))
        },
        close: () => {},
      } as unknown as Viewer['socket'],
      ...extra,
    })
    const spectator = makeViewer('view')
    const nativeController = makeViewer('control', { native: randomUUID() })
    const webController = makeViewer('control')
    session.attach(spectator)
    session.attach(nativeController)
    session.attach(webController)

    await session.input(spectator, { action: 'resize', width: 500, height: 700 }, tabId)
    expect(states.at(-1)).toMatchObject({ width: 1280, height: 800 })

    await session.input(
      nativeController,
      { action: 'resize', width: 500, height: 700 },
      tabId,
    )
    expect(states.at(-1)).toMatchObject({ width: 1280, height: 800 })

    await session.input(
      webController,
      { action: 'resize', width: 500, height: 700 },
      randomUUID(),
    )
    expect(states.at(-1)).toMatchObject({ width: 1280, height: 800 })

    await session.input(webController, { action: 'resize', width: 500, height: 700 },
      tabId)
    expect(states.at(-1)).toMatchObject({ width: 500, height: 700 })
    await session.shutdown()
  } finally {
    if (previous === undefined) delete process.env.CHAT_DATA_DIR
    else process.env.CHAT_DATA_DIR = previous
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('playwrightPage serializes clipped still captures and coalesces overlapping resizes', async () => {
  const trace: string[] = []
  let finishStill!: () => void
  const cdp = {
    on: () => {},
    send: async (method: string, params?: Record<string, unknown>) => {
      if (method === 'Page.getFrameTree') return { frameTree: { frame: { id: 'main' } } }
      if (method === 'Page.captureScreenshot') {
        const clip = params?.clip as { width: number; height: number }
        trace.push(`still:start:${clip.width}x${clip.height}`)
        await new Promise<void>(resolve => {
          finishStill = resolve
        })
        trace.push(`still:end:${clip.width}x${clip.height}`)
        return { data: 'cG5n' }
      }
      return {}
    },
  }
  let viewport = { width: 450, height: 800 }
  const page = {
    context: () => ({ newCDPSession: async () => cdp }),
    on: () => {},
    setViewportSize: async (size: { width: number; height: number }) => {
      viewport = size
      trace.push(`resize:${size.width}x${size.height}`)
    },
    viewportSize: () => viewport,
  }
  const events: string[] = []
  const run = await playwrightPage(
    page as never,
    new Navigation(() => {}),
    event => {
      if (event.kind === 'viewport') events.push(`${event.width}x${event.height}`)
    },
    viewport,
  )
  trace.length = 0

  // Start a clipped still capture, then queue multiple resizes and another still while it runs.
  const firstStill = run({ kind: 'still', x: 0, y: 0, scale: 2 })
  await Promise.resolve()
  const r1 = run({ kind: 'resize', width: 700, height: 800 })
  const staleStill = run({ kind: 'still', x: 0, y: 0, scale: 2 })
  const r2 = run({ kind: 'resize', width: 900, height: 800 })
  expect(trace).toEqual(['still:start:450x800'])

  finishStill()
  const [stillResult, skippedResult] = await Promise.all([firstStill, staleStill, r1, r2])
  expect(stillResult?.image).toBe('cG5n')
  expect(skippedResult).toBeUndefined()
  expect(trace).toEqual([
    'still:start:450x800',
    'still:end:450x800',
    'resize:900x800',
  ])
  expect(events).toEqual(['900x800'])
})

test('browser colorScheme applies on launch and updates live tabs for controllers only', async () => {
  const createdSchemes: Array<string | undefined> = []
  const commands: unknown[] = []
  const profiles = {
    create: async (
      _url: URL,
      _listener: Emit,
      _size: { width: number; height: number },
      colorScheme?: 'light' | 'dark',
    ) => {
      createdSchemes.push(colorScheme)
      return async (command: unknown) => {
        commands.push(command)
      }
    },
  } as unknown as Profiles

  const tab = new Tab(
    { id: randomUUID(), url: 'https://example.test/', title: '' },
    profiles,
    () => {},
    'dark',
  )
  await tab.navigate('https://example.test/', true, () => {})
  expect(createdSchemes).toEqual(['dark'])

  await tab.setColorScheme('dark')
  expect(commands.filter(c => (c as { kind?: string }).kind === 'colorScheme')).toEqual(
    [],
  )

  await tab.setColorScheme('light')
  expect(commands).toContainEqual({ kind: 'colorScheme', colorScheme: 'light' })
  await tab.close()

  // playwrightPage applies initial colorScheme and live colorScheme updates via emulateMedia.
  const mediaCalls: Array<{ colorScheme?: string }> = []
  const cdp = {
    on: () => {},
    send: async (method: string) =>
      method === 'Page.getFrameTree' ? { frameTree: { frame: { id: 'main' } } } : {},
  }
  const page = {
    context: () => ({ newCDPSession: async () => cdp }),
    on: () => {},
    setViewportSize: async () => {},
    emulateMedia: async (opts: { colorScheme?: string }) => {
      mediaCalls.push(opts)
    },
  }
  const run = await playwrightPage(
    page as never,
    new Navigation(() => {}),
    () => {},
    { width: 800, height: 600 },
    'dark',
  )
  expect(mediaCalls).toEqual([{ colorScheme: 'dark' }])
  await run({ kind: 'colorScheme', colorScheme: 'light' })
  expect(mediaCalls).toEqual([{ colorScheme: 'dark' }, { colorScheme: 'light' }])

  // Session-level colorScheme ignores view-only spectators.
  const dir = mkdtempSync(join(tmpdir(), 'browser-scheme-'))
  const previous = process.env.CHAT_DATA_DIR
  process.env.CHAT_DATA_DIR = dir
  try {
    const session = new BrowserSession('session')
    const makeViewer = (access: 'view' | 'control'): Viewer => ({
      sessionId: 'session',
      userId: access,
      access,
      admin: access === 'control',
      highDensity: false,
      socket: {
        readyState: 1,
        bufferedAmount: 0,
        send: () => {},
        close: () => {},
      } as unknown as Viewer['socket'],
    })
    const spectator = makeViewer('view')
    const controller = makeViewer('control')
    session.attach(spectator)
    session.attach(controller)

    await session.input(spectator, { action: 'colorScheme', colorScheme: 'dark' })
    expect((session as unknown as { colorScheme?: string }).colorScheme).toBeUndefined()

    await session.input(controller, { action: 'colorScheme', colorScheme: 'dark' })
    expect((session as unknown as { colorScheme?: string }).colorScheme).toBe('dark')
    await session.shutdown()
  } finally {
    if (previous === undefined) delete process.env.CHAT_DATA_DIR
    else process.env.CHAT_DATA_DIR = previous
    rmSync(dir, { recursive: true, force: true, maxRetries: 3 })
  }
})

test('connectBrowser reconnects automatically after drops and stops after close', async () => {
  expect(defaultReconnectDelay(0)).toBe(500)
  expect(defaultReconnectDelay(1)).toBe(1000)
  expect(defaultReconnectDelay(10)).toBe(15_000)

  const server = new WebSocketServer({ host: '127.0.0.1', port: 0 })
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Missing port')
  const url = `ws://127.0.0.1:${address.port}`

  let connections = 0
  let offlineCount = 0
  const states: BrowserState[] = []
  const wait = () => Promise.withResolvers<void>()
  const firstState = wait()
  const secondState = wait()
  let firstSocket: WsSocket | undefined

  server.on('connection', ws => {
    const id = ++connections
    if (id === 1) firstSocket = ws
    ws.on('message', raw => {
      const msg = JSON.parse(String(raw))
      if (!msg.ticket) return
      const payload: BrowserState = {
        tabs: [],
        url: '',
        revision: id,
        width: 1280,
        height: 800,
      }
      ws.send(JSON.stringify(payload))
    })
  })

  const delays: number[] = []
  const client = connectBrowser({
    url,
    ticket: async () => ({ ticket: `t-${connections}` }),
    state: next => {
      states.push(next)
      if (next.revision === 1) firstState.resolve()
      if (next.revision === 2) secondState.resolve()
    },
    frame: () => {},
    offline: () => {
      offlineCount++
    },
    reconnectDelay: attempt => {
      delays.push(attempt)
      return 20
    },
  })

  try {
    await firstState.promise
    expect(offlineCount).toBe(0)

    // Drop the server socket; client notifies offline and reconnects automatically.
    firstSocket?.terminate()
    await secondState.promise
    expect(offlineCount).toBe(1)
    expect(delays).toEqual([0])
    expect(states.map(s => s.revision)).toEqual([1, 2])

    // Explicit close stops reconnecting and suppresses offline callbacks.
    client.close()
    await new Promise(resolve => setTimeout(resolve, 60))
    expect(connections).toBe(2)
    expect(offlineCount).toBe(1)
  } finally {
    client.close()
    await new Promise<void>(resolve => server.close(() => resolve()))
  }
})
