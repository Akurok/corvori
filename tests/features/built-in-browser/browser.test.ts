import { browserPoint } from '@/components/chat/browser/connection'
import { toolRememberOption } from '@cv/convex/lib/tool/approvalPolicy'
import { rememberApproval } from '@cv/convex/model/chat/approvalMemory'
import { transcriptParts } from '@cv/convex/model/chat/transcriptParts'
import { browserAccess, change } from '@cv/convex/model/session/browser'
import { getApprovals, removeApproval } from '@cv/convex/model/session/state'
import { createBrowserTool } from '@cv/convex/model/tool/browser'
import { browserOrigin, viewerInput } from '@cv/core/browser'
import { checkAddress } from '@cv/sidecar/browser/network'
import { expect, test } from 'bun:test'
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
