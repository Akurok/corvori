import type { Doc, Id } from '@cv/convex/_generated/dataModel'
import type { ActionCtx } from '@cv/convex/_generated/server'
import { approveTool } from '@cv/convex/model/chat/approvals'
import { finishPathRecheck, pathRecheckSnapshot } from '@cv/convex/model/chat/pathRecheck'
import { recheckPaths } from '@cv/convex/model/chat/pathRecheckAction'
import { pendingPathCall } from '@cv/convex/model/chat/pendingPathApprovals'
import { notifyToolApprovals } from '@cv/convex/model/notifications/records'
import { setApprovals } from '@cv/convex/model/session/state'
import { _patchMessage } from '@cv/convex/model/stream/lifecycleProgress'
import { resumeIfSettled } from '@cv/convex/model/stream/subagents'
import { createReadFileTool } from '@cv/convex/model/tool/files'
import { callMcpTool } from '@cv/convex/model/tool/mcp'
import { rememberedPathDecision } from '@cv/convex/model/tool/rememberedPathPolicy'
import { createShellTool } from '@cv/convex/model/tool/shellTools'
import type { FinishPathRecheck, PathRecheck } from '@cv/convex/validators/approvals'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { mkdir, rm, symlink, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createTempDirectory } from '~/tests/helpers/temp-directory'
import { fakeCtx } from '~/tests/setup/subagents'

let base: string
let root: string
let server: ReturnType<typeof Bun.serve>
let pathServiceReady = true
const previousUrl = process.env.SIDECAR_URL
const previousData = process.env.CHAT_SIDECAR_DATA_DIR
beforeAll(async () => {
  base = await createTempDirectory('pending-path-')
  root = join(base, 'project')
  await mkdir(root)
  await mkdir(join(base, 'outside'))
  await writeFile(join(base, 'outside/note'), 'example')
  process.env.CHAT_SIDECAR_DATA_DIR = join(base, 'data')
  const { createApp } = await import('@cv/sidecar/main')
  const app = createApp(async (c, next) =>
    pathServiceReady ? next() : c.text('Unavailable', 503)
  )
  server = Bun.serve({ port: 0, hostname: '127.0.0.1', fetch: app.fetch })
  process.env.SIDECAR_URL = server.url.origin
})
afterAll(async () => {
  server?.stop(true)
  if (previousUrl === undefined) delete process.env.SIDECAR_URL
  else process.env.SIDECAR_URL = previousUrl
  if (previousData === undefined) delete process.env.CHAT_SIDECAR_DATA_DIR
  else process.env.CHAT_SIDECAR_DATA_DIR = previousData
  if (base) await rm(base, { recursive: true, force: true })
})

const sessionId = (id: string) => id as Id<'sessions'>

function pending(name: string, path: string, id = name) {
  return {
    type: 'tool-' + name,
    toolCallId: id,
    input: name === 'shell'
      ? { cmd: 'pwd', cwd: path, desc: 'Print directory' }
      : { path },
    approval: { id },
    approvalPaths: [path],
    approvalPathStatus: 'paths',
    state: 'approval-requested',
  }
}

function fixture(origin = 'root') {
  const grant = join(base, 'outside')
  const ids = ['root', 'child', 'sibling', 'other']
  const children = ['child', 'sibling']
  const sessions = ids.map((_id) => ({
    _id,
    ownerId: 'user_1',
    folderId: 'folder',
    ...(children.includes(_id) && { parent: { sessionId: 'root' } }),
  }))
  const streams = ids.map((id) => ({
    _id: id + '_stream',
    sessionId: id,
    invokedBy: 'user_1',
    agentId: 'agent',
    generation: 1,
    command: { kind: 'invoke' },
    leaseExpiresAt: Date.now() + 60_000,
    state: {
      phase: 'awaiting_approval',
      processingMessageId: id + '_message',
      processingContentId: id + '_content',
    },
  }))
  const contents = ids.map((id) => ({
    _id: id + '_content',
    segmentIndex: 0,
    version: 1,
    parts: [
      ...(id === origin ? [pending('write_file', grant, 'grant')] : []),
      ...['read_file', 'write_file', 'edit_file'].map((name) =>
        pending(name, join(grant, 'note'))
      ),
    ],
  }))
  const state = { _id: 'root_state', sessionId: 'root', toolApprovals: {} }
  const store = fakeCtx({
    docs: [
      ...sessions,
      ...streams,
      ...contents,
      ...ids.map((id) => ({ _id: id + '_message', selectedVersion: 1 })),
      {
        _id: 'folder',
        ownerId: 'user_1',
        name: 'Test',
        revision: 0,
        sources: [{ id: 'main', path: root, label: 'Test' }],
      },
      {
        _id: 'agent',
        ownerId: 'user_1',
        name: 'Test',
        tools: ['shell', 'read_file', 'edit_files'],
      },
      { _id: 'user_1', role: 'admin' },
      state,
    ],
    streamsBySession: Object.fromEntries(
      streams.map((s) => [s.sessionId, [s]]),
    ),
    sessionsByParent: {
      root: sessions.filter((s) => children.includes(s._id)),
    },
    membershipsBySession: { root: [{ _id: 'member', userId: 'user_1' }] },
    sessionStates: [state],
  })
  const jobs = () =>
    store.scheduled.filter(({ args }) =>
      getFunctionName(args[1] as never) === 'actions/streams:_recheckPaths'
    ).map(({ args }) => args[2] as PathRecheck)
  const action = {
    runQuery: (_: unknown, args: PathRecheck) => pathRecheckSnapshot(store.ctx, args),
    runMutation: (_: unknown, args: FinishPathRecheck) =>
      finishPathRecheck(store.ctx, args),
  } as unknown as ActionCtx
  const remember = () =>
    approveTool(store.ctx, {
      sessionId: sessionId('root'),
      ...(origin !== 'root' && { childSessionId: sessionId(origin) }),
      approved: true,
      toolCallId: 'grant',
      approvalId: 'grant',
      remember: 'paths',
    })
  return { ...store, grant, jobs, action, remember, contents, streams }
}

test.each(['root', 'child'])('a path remembered by %s settles the family once',
  async (origin) => {
    const f = fixture(origin)
    for (const stream of f.streams.slice(0, 3)) {
      await notifyToolApprovals(f.ctx, stream as never, sessionId('root'))
    }
    const notices = [...f.byId.values()].filter((row) =>
      row.kind === 'approval_required'
    ) as Doc<'notifications'>[]
    await f.remember()
    expect(f.jobs()).toHaveLength(3)
    const readNotice = notices.find((n) => n.approval?.toolCallId === 'read_file')!
    expect(readNotice.requestState).toBe('pending')
    for (const job of f.jobs()) {
      await recheckPaths(f.action, job)
      await recheckPaths(f.action, job)
      await finishPathRecheck(f.ctx, job)
    }
    for (const row of f.contents.slice(0, 3)) {
      expect(row.parts.filter((p) => p.toolCallId !== 'grant')).toMatchObject(
        Array.from({ length: 3 }, () => ({
          state: 'approval-responded',
          approval: { approved: true, source: 'path' },
        })),
      )
    }
    expect(notices.every((n) => n.requestState === 'handled')).toBe(true)
    expect(f.streams.map((s) => s.state.phase)).toEqual([
      'pending',
      'pending',
      'pending',
      'awaiting_approval',
    ])
    expect(f.streams.map((s) => s.generation)).toEqual([2, 2, 2, 1])
  })

test('rechecks a late-arriving request, retaining denials and failing closed after revocation', async () => {
  const f = fixture()
  f.streams[1]!.state.phase = 'streaming'
  await f.remember()
  const child = f.streams[1]!
  await resumeIfSettled(f.ctx, child as never, f.contents[1]!.parts)
  const job = f.jobs().find((j) => j.streamId === child._id)!
  await approveTool(f.ctx, {
    sessionId: sessionId('root'),
    childSessionId: sessionId('child'),
    toolCallId: 'write_file',
    approved: false,
  })
  const action = {
    ...f.action,
    runMutation: async (_: unknown, args: FinishPathRecheck) => {
      await setApprovals(f.ctx, sessionId('root'), 'paths', [])
      await finishPathRecheck(f.ctx, args)
    },
  } as unknown as ActionCtx
  await recheckPaths(action, job)
  const refresh = f.jobs().at(-1)!
  expect(refresh.token).not.toBe(job.token)
  await recheckPaths(f.action, refresh)
  expect(f.contents[1]!.parts[0]?.approvalPaths).toEqual([
    join(f.grant, 'note'),
  ])
  expect(f.contents[1]!.parts.map((p) => p.state)).toEqual([
    'approval-requested',
    'output-denied',
    'approval-requested',
  ])
  expect(f.contents[1]!.parts.every((p) => !('approvalRecheck' in p))).toBe(
    true,
  )
})

test('settles legacy requests while an unanswered question keeps the stream parked', async () => {
  const f = fixture()
  const child = f.contents[1]!
  f.streams[1]!.state.phase = 'awaiting_input'
  const legacy = pending('read_file', join(f.grant, 'note'))
  const { approvalPaths: _paths, approvalPathStatus: _status, ...part } = legacy
  f.byId.get(child._id)!.parts = [
    part,
    {
      type: 'tool-ask',
      toolCallId: 'question',
      state: 'input-available',
      input: {},
    },
  ]
  await f.remember()
  const job = f.jobs().find((queued) => queued.streamId === 'child_stream')!
  await recheckPaths(f.action, job)
  expect(child.parts[0]).toMatchObject({
    state: 'approval-responded',
    approval: { source: 'path' },
  })
  expect(f.streams[1]!.state.phase).toBe('awaiting_input')
  expect(f.streams[1]!.generation).toBe(1)
})

test('an interrupted check releases review, and its delayed result cannot settle the call', async () => {
  const f = fixture()
  await f.remember()
  const job = f.jobs()[0]!
  await finishPathRecheck(f.ctx, job)
  await recheckPaths(f.action, job)
  expect(f.contents[0]!.parts[1]).toMatchObject({
    state: 'approval-requested',
    approvalPathStatus: 'analysis',
  })
  expect(f.streams[0]!.generation).toBe(1)
})

test.each([false, true])(
  'exec rechecks a late sibling across resume and publishes only if still needed (revoked: %s)',
  async (revoked) => {
    const f = fixture()
    const stream = f.streams[0]!
    const row = f.contents[0]!
    stream.state.phase = 'streaming'
    row.parts = []
    const parent = {
      type: 'tool-exec',
      toolCallId: 'batch',
      state: 'input-available',
    }
    const origin = { ...pending('write_file', f.grant, 'grant'), scriptId: 'batch' }
    const sibling = {
      ...pending('read_file', join(f.grant, 'note')),
      scriptId: 'batch',
    }
    const db = (f.ctx as { db: { get: (id: string) => Promise<object> } }).db
    // Convex reads return snapshots, even if this mutation later patches the row.
    const ctx = {
      ...f.ctx as object,
      db: {
        ...db,
        get: async (id: string) => structuredClone(await db.get(id)),
      },
    } as unknown as Parameters<typeof _patchMessage>[0]
    const action = {
      ...f.action,
      runMutation: (_: unknown, args: FinishPathRecheck) => finishPathRecheck(ctx, args),
    } as unknown as ActionCtx
    const publish = (parts: unknown[]) =>
      _patchMessage(ctx, {
        streamId: stream._id as never,
        generation: 1,
        parts,
      })
    const noticesForSibling = () =>
      [...f.byId.values()].filter((item) =>
        (item.approval as { toolCallId?: string })?.toolCallId
          === sibling.toolCallId
        && item.sessionId === 'root'
      )
    await publish([parent, origin])
    await f.remember()
    await publish([parent, origin, sibling])

    const job = f.jobs().find((queued) => queued.streamId === stream._id)!
    expect(row.parts[1]?.state).toBe('approval-responded')
    expect(row.parts[2]).toMatchObject({ approvalRecheck: job.token })
    expect(noticesForSibling()).toHaveLength(0)

    stream.state.phase = 'awaiting_approval'
    await resumeIfSettled(f.ctx, stream as never, row.parts)
    expect(stream.generation).toBe(2)
    if (revoked) await setApprovals(f.ctx, sessionId('root'), 'paths', [])
    await recheckPaths(action, job)
    await recheckPaths(action, job)
    if (revoked) {
      expect(row.parts[2]).toMatchObject({ state: 'approval-requested' })
      expect(noticesForSibling()).toHaveLength(1)
    } else {
      expect(row.parts[2]).toMatchObject({
        state: 'approval-responded',
        approval: { approved: true, source: 'path' },
      })
      expect(noticesForSibling()).toHaveLength(0)
    }
    expect(row.parts[2]).not.toHaveProperty('approvalRecheck')
    expect(stream.generation).toBe(2)
  },
)

function workspaceContext() {
  const grant = join(base, 'outside')
  return {
    sessionId: sessionId('root'),
    ownerId: sessionId('root'),
    workspaceId: 'folder',
    workspace: {
      workspaceId: 'folder',
      path: root,
      label: 'Fixture',
      sources: [{ id: 'main', path: root, label: 'Fixture' }],
    },
    approvals: async () => ({ paths: [grant] }),
  }
}

test('directory approvals cannot authorize shell calls, including stale decisions', async () => {
  const context = workspaceContext()
  const cwd = join(base, 'outside')
  const shell = { id: 'shell', name: 'shell', input: { cmd: 'pwd', cwd } }
  for (const sandbox of [undefined, true, false]) {
    const input = { ...shell.input, sandbox }
    expect(pendingPathCall({ ...pending('shell', cwd), input })).toBe(false)
    expect((await rememberedPathDecision(context, { ...shell, input }, [cwd])).approved)
      .toBe(false)
  }
  const tool = await createShellTool({
    ...context,
    pathApprovedCalls: new Set(['shell']),
    pathPolicy: async () => ({ sessionPaths: [cwd], approvals: { paths: [cwd] } }),
  })
  const output = tool.execute!(shell.input, {
    toolCallId: 'shell',
    messages: [],
    context: undefined as never,
  }) as AsyncIterable<unknown>
  await expect(Array.fromAsync(output)).rejects.toThrow('cannot approve a shell command')
})

test('file rechecks fail closed when the sidecar is unavailable', async () => {
  try {
    pathServiceReady = false
    const f = fixture()
    await f.remember()
    await recheckPaths(f.action, f.jobs()[0]!)
    expect(f.contents[0]!.parts[1]).toMatchObject({
      state: 'approval-requested',
      approvalPathStatus: 'analysis',
    })
  } finally {
    pathServiceReady = true
  }
})

test('revalidates automatically settled file calls before execution and at the sidecar', async () => {
  const context = workspaceContext()
  const link = join(root, 'link')
  const grant = join(base, 'outside')
  await symlink(join(grant, 'note'), link)
  const options = {
    toolCallId: 'read',
    messages: [],
    context: undefined as never,
  }
  let paths = [grant]
  const read = await createReadFileTool({
    ...context,
    pathApprovedCalls: new Set(['read']),
    pathPolicy: async () => ({
      approvals: { paths: [grant] },
      sessionPaths: paths,
    }),
  })
  const run = () => read.execute!({ path: link }, options)
  expect(JSON.parse(await run() as string).content).toBe('example')
  paths = []
  await expect(run()).rejects.toThrow('requires re-approval')
  paths = [grant]
  await unlink(link)
  const other = join(root, 'other')
  await writeFile(other, 'other')
  await symlink(other, link)
  await expect(run()).rejects.toThrow('requires re-approval')
  await expect(callMcpTool('read_file', {
    sessionId: context.sessionId,
    workspaceId: context.workspaceId,
    workspace: context.workspace,
    path: link,
    allowedPaths: paths,
    requirePathGrant: true,
  })).rejects.toThrow('fresh approval')
})

test('a saved folder settles pending files without touching a shell review', async () => {
  const f = fixture()
  const call = {
    ...pending('shell', f.grant),
    approvalSensitivePaths: [join(f.grant, 'private.key')],
  }
  const row = f.contents[1]!
  row.parts = [call, pending('read_file', join(f.grant, 'note'))]
  await f.remember()
  const job = f.jobs().find((job) => job.streamId === 'child_stream')!
  expect(row.parts[0]).not.toHaveProperty('approvalRecheck')
  await recheckPaths(f.action, job)
  expect(row.parts[0]).toEqual(call)
  expect(row.parts[1]?.state).toBe('approval-responded')
  expect(f.streams[1]!.state.phase).toBe('awaiting_approval')
})
