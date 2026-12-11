import { resolveAttachmentHistoryParts } from '@cv/convex/model/stream/attachmentHistory'
import { FILE_TEXT_MAX_BYTES } from '@cv/core/const'
import { canReplayToolContext } from '@cv/core/tool-context'
import * as checkpointModule from '@cv/sidecar/checkpoints/manager'
import { CheckpointManager } from '@cv/sidecar/checkpoints/manager'
import { createApp } from '@cv/sidecar/main'
import { readWorkspaceFile, writeWorkspaceFile } from '@cv/sidecar/mcp/workspace/workspace'
import { resolveShellDirectory } from '@cv/sidecar/shell/directory'
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { existsSync } from 'node:fs'
import { link, lstat, mkdir, mkdtemp, readFile, rm, symlink, writeFile } from 'node:fs/promises'
import path from 'node:path'
import { CheckpointBarrierStorage, checkpointDeadline } from '~/tests/helpers/checkpoint-barrier'
import { createTempDirectory } from '~/tests/helpers/temp-directory'

const original = new TextEncoder().encode('original attachment\n')
const previousData = process.env.CHAT_SIDECAR_DATA_DIR
let root: string
let app: ReturnType<typeof createApp>
let storage: ReturnType<typeof Bun.serve>
let uploaded: ArrayBuffer | undefined

beforeAll(async () => {
  root = await createTempDirectory('session-attachments-')
  process.env.CHAT_SIDECAR_DATA_DIR = path.join(root, 'data')
  app = createApp((_, next) => next())
  storage = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    async fetch(request) {
      if (request.method === 'GET') return new Response(original)
      uploaded = await request.arrayBuffer()
      return Response.json({ storageId: 'stored_snapshot' })
    },
  })
})

afterAll(async () => {
  storage?.stop(true)
  if (previousData === undefined) delete process.env.CHAT_SIDECAR_DATA_DIR
  else process.env.CHAT_SIDECAR_DATA_DIR = previousData
  if (root) await rm(root, { recursive: true, force: true })
})

function call(action: string, body: unknown) {
  return app.request(`/session-files/${action}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  })
}

function workspace(sessionId: string) {
  return {
    sessionId,
    workspaceId: sessionId,
    workspace: {
      workspaceId: sessionId,
      label: 'Session directory',
      path: '.',
      sessionFiles: true,
      sessionOnly: true,
    },
  }
}

test('copies once, edits in a chat without a project, and publishes an independent snapshot', async () => {
  const target = {
    sessionId: 'root',
    operationId: 'copy',
    path: 'session://in/notes.txt',
  }
  const copy = { ...target, url: storage.url.href, byteLength: original.length }
  expect((await call('stage-copy', copy)).ok).toBe(true)
  expect((await call('commit-copy', target)).ok).toBe(true)
  expect((await call('commit-copy', target)).ok).toBe(true)
  await call('cleanup-transfer', {
    operationId: target.operationId,
    discardUpload: false,
  })

  const directory = await resolveShellDirectory(workspace('root'))
  expect(directory.cwd).toBe(path.join(root, 'data', 'sessions', 'root'))
  expect(directory.environment.SESSION_DIR).toBe(directory.cwd)
  const file = await readWorkspaceFile({
    ...workspace('root'),
    filePath: 'in/notes.txt',
  })
  expect(file).toMatchObject({
    path: target.path,
    content: 'original attachment\n',
  })
  await writeWorkspaceFile({
    ...workspace('root'),
    filePath: 'session://out.txt',
    content: 'edited',
  })
  const output = {
    ...target,
    operationId: 'publish',
    path: 'session://out.txt',
    url: storage.url.href,
  }
  const published = await call('publish', output)
  expect(await published.json()).toEqual({
    filename: 'out.txt',
    storageId: 'stored_snapshot',
    mediaType: 'text/plain',
  })
  expect(new TextDecoder().decode(uploaded)).toBe('edited')
  await writeFile(path.join(directory.cwd, 'out.txt'), 'changed again')
  expect(new TextDecoder().decode(uploaded)).toBe('edited')
  expect(await readFile(path.join(directory.cwd, 'in', 'notes.txt'))).toEqual(
    Buffer.from(original),
  )
  expect(await (await fetch(storage.url)).text()).toBe('original attachment\n')
})

test('copies and publishes through relative and absolute paths using file tool access', async () => {
  const project = await mkdtemp(path.join(root, 'project-'))
  const linked = await mkdtemp(path.join(root, 'linked-'))
  const external = path.join(root, 'external', 'report.txt')
  const context = {
    sessionId: 'ordinary-paths',
    workspaceId: 'project',
    workspace: {
      workspaceId: 'project',
      path: project,
      label: 'Project',
      sources: [
        { id: 'primary', path: project, label: 'Primary' },
        { id: 'linked', path: linked, label: 'Linked' },
      ],
    },
  }
  const relative = 'nested/report.txt'
  const absolute = path.join(linked, 'report.txt')
  const inputs = [relative, absolute, external]
  const resolve = (paths: string[], allowedPaths?: string[]) =>
    app.request('/workspace/resolve-aliases', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        ...context,
        paths,
        allowedPaths,
        allowUnscoped: true,
      }),
    })

  expect((await resolve([external])).ok).toBe(false)
  const resolved = await resolve(inputs, [external])
  expect(resolved.ok).toBe(true)
  const targets = await resolved.json() as {
    path: string
    authority: unknown
  }[]
  expect(targets.map(({ path }) => path)).toEqual([
    path.join(project, relative),
    absolute,
    external,
  ])

  for (const [index, resolved] of targets.entries()) {
    const target = {
      sessionId: context.sessionId,
      operationId: `ordinary-copy-${index}`,
      path: inputs[index],
      binding: { ...resolved, authority: JSON.stringify(resolved.authority) },
    }
    const copy = {
      ...target,
      url: storage.url.href,
      byteLength: original.length,
    }
    expect((await call('stage-copy', copy)).ok).toBe(true)
    expect(await (await call('commit-copy', target)).json()).toEqual({
      status: 'committed',
    })
    await call('cleanup-transfer', {
      operationId: target.operationId,
      discardUpload: false,
    })
    expect(await readFile(resolved.path)).toEqual(Buffer.from(original))
    const published = await call('publish', {
      ...target,
      operationId: `ordinary-publish-${index}`,
      url: storage.url.href,
    })
    expect(published.ok).toBe(true)
    expect(Buffer.from(uploaded!)).toEqual(Buffer.from(original))
  }
  expect(await (await resolve(inputs, [external])).json()).toEqual(targets)
})

test.skipIf(process.platform !== 'linux' || !existsSync('/dev/shm'))(
  'copies across volumes without overwrite and rolls back only its own file',
  async () => {
    const external = await mkdtemp('/dev/shm/corvori-transfer-')
    try {
      const { dev, ino } = await lstat(external)
      expect(dev).not.toBe((await lstat(root)).dev)
      const pathOnVolume = path.join(external, 'report.txt')
      const target = {
        sessionId: 'external-copy',
        operationId: 'copy-external',
        path: 'workspace://report.txt',
        binding: {
          path: pathOnVolume,
          root: { path: external, dev, ino },
          authority: 'fixture',
        },
      }
      const staged = {
        ...target,
        url: storage.url.href,
        byteLength: original.length,
      }
      expect((await call('stage-copy', staged)).ok).toBe(true)
      expect(await (await call('commit-copy', target)).json()).toEqual({
        status: 'committed',
      })
      expect(await (await call('commit-copy', target)).json()).toEqual({
        status: 'committed',
      })
      expect(await readFile(pathOnVolume)).toEqual(Buffer.from(original))
      const conflict = { ...staged, operationId: 'copy-conflict' }
      expect((await call('stage-copy', conflict)).ok).toBe(true)
      expect(await (await call('commit-copy', conflict)).json()).toEqual({
        status: 'occupied',
      })
      expect(
        (await call('cleanup-transfer', {
          operationId: conflict.operationId,
          rollback: conflict,
          discardUpload: false,
        })).ok,
      ).toBe(true)
      expect(await readFile(pathOnVolume)).toEqual(Buffer.from(original))
      await rm(pathOnVolume)
      await writeFile(pathOnVolume, 'replacement')
      expect(
        (await call('cleanup-transfer', {
          operationId: target.operationId,
          rollback: target,
          discardUpload: false,
        })).ok,
      ).toBe(true)
      expect(await readFile(pathOnVolume, 'utf8')).toBe('replacement')
      expect(
        (await call('publish', {
          ...target,
          operationId: 'publish-external',
          url: storage.url.href,
        })).ok,
      ).toBe(true)
      expect(new TextDecoder().decode(uploaded)).toBe('replacement')
      expect(
        (await call('publish', {
          ...target,
          operationId: 'bad-root',
          binding: {
            ...target.binding,
            root: { ...target.binding.root, ino: ino + 1 },
          },
          url: storage.url.href,
        })).ok,
      ).toBe(false)
    } finally {
      await rm(external, { recursive: true, force: true })
    }
  },
)

test('transfer routes reject escapes, hard links, incomplete copies, and existing targets', async () => {
  const sessionId = 'isolated'
  const session = await resolveShellDirectory(workspace(sessionId))
  const outside = path.join(root, 'outside')
  await mkdir(outside)
  await writeFile(path.join(outside, 'file.txt'), 'outside')
  await symlink(outside, path.join(session.cwd, 'other'))
  await link(
    path.join(outside, 'file.txt'),
    path.join(session.cwd, 'linked.txt'),
  )
  const transfer = {
    sessionId,
    url: storage.url.href,
    byteLength: original.length,
  }
  for (const [index, file] of [
    'workspace://file.txt',
    'session://../file.txt',
    'session://other/file.txt',
    'session://linked.txt',
  ].entries()) {
    expect(
      (
        await call('publish', {
          ...transfer,
          operationId: `bad-${index}`,
          path: file,
        })
      ).ok,
    ).toBe(false)
  }
  const target = {
    ...transfer,
    operationId: 'partial',
    path: 'session://partial.txt',
  }
  expect(
    (await call('stage-copy', { ...target, byteLength: original.length + 1 }))
      .ok,
  ).toBe(false)
  expect((await call('commit-copy', target)).ok).toBe(false)
  expect((await call('stage-copy', target)).ok).toBe(true)
  await writeFile(path.join(session.cwd, 'partial.txt'), 'existing')
  expect(await (await call('commit-copy', target)).json()).toEqual({
    status: 'occupied',
  })
  await call('cleanup-transfer', {
    operationId: target.operationId,
    rollback: target,
    discardUpload: false,
  })
  expect(await readFile(path.join(session.cwd, 'partial.txt'), 'utf8')).toBe(
    'existing',
  )
})

test('two staged copies cannot commit to the same filename', async () => {
  const target = { sessionId: 'race', path: 'session://attachments/notes.txt' }
  const copies = ['race1', 'race2'].map((operationId) => ({
    ...target,
    operationId,
    url: storage.url.href,
    byteLength: original.length,
  }))
  await Promise.all(
    copies.map(async (copy) => {
      expect((await call('stage-copy', copy)).ok).toBe(true)
    }),
  )
  const outcomes = await Promise.all(
    copies.map(
      async (copy) =>
        (await call('commit-copy', copy)).json() as Promise<{ status: string }>,
    ),
  )
  expect(outcomes.map(({ status }) => status).sort()).toEqual([
    'committed',
    'occupied',
  ])
  const loser = copies[outcomes.findIndex(({ status }) => status === 'occupied')]
  const next = { ...loser, path: 'session://attachments/notes-2.txt' }
  expect(await (await call('commit-copy', next)).json()).toEqual({
    status: 'committed',
  })
  expect(await (await call('commit-copy', next)).json()).toEqual({
    status: 'committed',
  })

  const { cwd } = await resolveShellDirectory(workspace('race'))
  await rm(path.join(cwd, 'attachments', 'notes.txt'))
  expect(await (await call('commit-copy', loser)).json()).toEqual({
    status: 'occupied',
  })
})

test('duplicates working files and permanently fences a deleted root', async () => {
  const sourceId = 'duplicate-source'
  const targetId = 'duplicate-target'
  const source = await resolveShellDirectory(workspace(sourceId))
  await writeFile(path.join(source.cwd, 'work.txt'), 'source')
  expect(
    (
      await call('duplicate', {
        sourceId,
        targetId,
        sessionIds: [sourceId],
        token: `${Date.now() + 30_000}:test`,
      })
    ).ok,
  ).toBe(true)
  const target = await resolveShellDirectory(workspace(targetId))
  await writeFile(path.join(target.cwd, 'work.txt'), 'target')
  expect(await readFile(path.join(source.cwd, 'work.txt'), 'utf8')).toBe(
    'source',
  )
  expect((await call('delete', { sessionId: sourceId })).ok).toBe(true)
  expect((await call('delete', { sessionId: sourceId })).ok).toBe(true)
  await expect(resolveShellDirectory(workspace(sourceId))).rejects.toThrow(
    'deleted',
  )
  expect(await readFile(path.join(target.cwd, 'work.txt'), 'utf8')).toBe(
    'target',
  )
})

test('keeps a PDF and its preview local while offering the original reference', async () => {
  const ctx = {
    runQuery: async () => ({
      storageId: 'original',
      previewStorageId: 'preview',
      previewMediaType: 'image/jpeg',
      filename: 'scan.pdf',
      mediaType: 'application/pdf',
      byteLength: 99,
    }),
    storage: {
      get: async () => {
        throw new Error('unexpected blob read')
      },
    },
  } as never
  const part = {
    type: 'file',
    url: 'attachment:original',
    attachmentId: 'original',
  }
  const result = await resolveAttachmentHistoryParts(ctx, part, {
    mediaActive: true,
    copyEnabled: true,
    readerEnabled: false,
    toolMediaActive: false,
  })
  expect(result).toEqual([
    {
      type: 'text',
      text: expect.stringContaining('attachment:original/scan.pdf'),
    },
  ])
})

test('workspace links snapshot only complete text within the shared byte limit', async () => {
  const context = workspace('file-link-limit')
  const { cwd } = await resolveShellDirectory(context)
  const text = 'é'.repeat(FILE_TEXT_MAX_BYTES / 2)
  await writeFile(path.join(cwd, 'at-limit.ts'), text)
  await writeFile(path.join(cwd, 'over-limit.ts'), text + 'x')
  await writeFile(path.join(cwd, 'fixture.pdf'), '%PDF-1.7')

  async function snapshot(file: string) {
    const response = await app.request('/workspace/read-file', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ ...context, path: file }),
    })
    expect(response.ok).toBe(true)
    return response.json()
  }

  expect(await snapshot('at-limit.ts')).toMatchObject({
    kind: 'text',
    truncated: false,
    content: text,
  })
  expect(await snapshot('over-limit.ts')).toEqual({
    kind: 'skipped',
    path: 'over-limit.ts',
    reason: 'text exceeds 50000 bytes',
  })
  expect(await snapshot('fixture.pdf')).toEqual({
    kind: 'skipped',
    path: 'fixture.pdf',
    reason: 'only UTF-8 text files are included',
  })
})

test('replays session notes only to agents with an effective file tool', () => {
  const note = {
    type: 'workspace',
    sender: { id: 'agent' },
    extra: {
      contextId: 'snapshot',
      sessionFiles: true,
      capabilities: ['copy_attachment'],
    },
  }
  expect(
    canReplayToolContext(
      note,
      ['read_attachment', 'task'],
      'agent',
      7,
      'snapshot',
    ),
  ).toBe(false)
  expect(
    canReplayToolContext(note, ['copy_attachment'], 'agent', 7, 'snapshot'),
  ).toBe(true)
  expect(
    canReplayToolContext(note, ['read_file'], 'other', 7, 'snapshot'),
  ).toBe(false)
})

test('a copy commit and rollback wait for overlapping captures without retry', async () => {
  const target = {
    sessionId: 'copy-fence',
    operationId: 'copy-fence',
    path: 'session://copy.txt',
  }
  const { workspace: copyWorkspace } = workspace(target.sessionId)
  const directory = await resolveShellDirectory(workspace(target.sessionId))
  await writeFile(path.join(directory.cwd, 'initial.txt'), 'held baseline')
  const copy = { ...target, url: storage.url.href, byteLength: original.length }
  expect((await call('stage-copy', copy)).ok).toBe(true)

  const checkpointStorage = new CheckpointBarrierStorage(
    path.join(root, 'copy-fence-checkpoints'),
    (text) => text === 'held baseline',
  )
  const manager = new CheckpointManager(checkpointStorage)
  const mock = spyOn(checkpointModule, 'checkpoints').mockReturnValue(manager)
  const write = manager.write.bind(manager)
  const reached = Promise.withResolvers<void>()
  const rollbackReached = Promise.withResolvers<void>()
  const writeSpy = spyOn(manager, 'write').mockImplementation((...args) => {
    if (writeSpy.mock.calls.length === 1) reached.resolve()
    else rollbackReached.resolve()
    return write(...args)
  })
  const owner = {
    sessionId: 'copy-fence-owner',
    groupId: 'copy-fence-owner',
    participantId: 'owner',
  }
  const capture = {
    ...owner,
    workspace: {
      ...copyWorkspace,
      path: directory.cwd,
      sessionOnly: false,
      sessionFiles: false,
      sources: [{ id: 'shared', path: directory.cwd, label: 'Shared' }],
    },
  }
  const paused = manager.begin(capture)

  let commit: ReturnType<typeof call> | undefined
  let rollback: ReturnType<typeof call> | undefined
  const destination = path.join(directory.cwd, 'copy.txt')
  try {
    await checkpointDeadline(checkpointStorage.until(1))
    commit = call('commit-copy', target)
    await checkpointDeadline(reached.promise)
    checkpointStorage.release()
    expect(await paused).toEqual({ queued: false })
    expect(await Bun.file(destination).exists()).toBe(false)
    await manager.finish({ ...owner, root: true, checkpointId: 'copy-fence' })
    expect((await checkpointDeadline(Promise.resolve(commit))).ok).toBe(true)
    expect(await readFile(destination)).toEqual(Buffer.from(original))

    const cleanupOwner = { ...capture, groupId: 'copy-rollback-fence' }
    expect(await manager.begin(cleanupOwner)).toEqual({ queued: false })
    rollback = call('cleanup-transfer', {
      operationId: target.operationId,
      rollback: target,
      discardUpload: false,
    })
    await checkpointDeadline(rollbackReached.promise)
    expect(await readFile(destination)).toEqual(Buffer.from(original))
    await manager.finish({ ...cleanupOwner, root: true, checkpointId: 'rollback-fence' })
    expect((await checkpointDeadline(Promise.resolve(rollback))).ok).toBe(true)
    await expect(readFile(destination)).rejects.toMatchObject({ code: 'ENOENT' })
  } finally {
    checkpointStorage.release()
    await Promise.allSettled([paused, commit, rollback])
    writeSpy.mockRestore()
    mock.mockRestore()
  }
})
