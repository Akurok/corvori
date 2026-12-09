import { CONCURRENT_OVERLAP_ISSUE } from '@cv/sidecar/checkpoints/forward'
import * as checkpointModule from '@cv/sidecar/checkpoints/manager'
import { CheckpointManager } from '@cv/sidecar/checkpoints/manager'
import { digest } from '@cv/sidecar/checkpoints/storage'
import { createApp } from '@cv/sidecar/main'
import { editWorkspaceFile, writeWorkspaceFile } from '@cv/sidecar/mcp/workspace/workspace'
import { runAuxiliaryWrite } from '@cv/sidecar/shell/auxiliary-write'
import { killShellJob, pollShellJob } from '@cv/sidecar/shell/registry'
import { afterEach, expect, spyOn, test } from 'bun:test'
import { mkdir, readFile, rm, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { CheckpointBarrierStorage, checkpointDeadline } from '~/tests/helpers/checkpoint-barrier'
import { waitFor } from '~/tests/helpers/shell-registry'
import { checkpointFixture } from '~/tests/helpers/turn-checkpoints'

const cleanup: string[] = []
afterEach(async () => {
  await Promise.all(
    cleanup.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  )
})

async function pausedFixture() {
  const f = await checkpointFixture(cleanup)
  const target = join(f.root, 'document')
  await writeFile(target, 'pause here')
  const storage = new CheckpointBarrierStorage(
    f.storage.root,
    (text) => text === 'pause here',
  )
  return { ...f, storage, target, manager: new CheckpointManager(storage) }
}

function otherCapture(id: string, ...roots: string[]) {
  return {
    groupId: id,
    participantId: id,
    sessionId: id,
    workspace: {
      workspaceId: id,
      path: roots[0],
      label: id,
      sources: roots.map((path, index) => ({
        id: String(index),
        path,
        label: id,
      })),
    },
  }
}

test('concurrent captures on overlapping roots proceed without queueing', async () => {
  const f = await pausedFixture()
  const nested = join(f.root, 'nested')
  const shared = join(f.base, 'shared')
  const independent = join(f.base, 'independent')
  await Promise.all([nested, shared, independent].map((root) => mkdir(root)))
  const multi = otherCapture('multi', shared, nested)
  const paused = f.manager.begin(f.begin)
  let overlapping: ReturnType<typeof f.manager.begin> | undefined
  try {
    await checkpointDeadline(f.storage.until(1))
    overlapping = f.manager.begin(multi)
    expect(
      await checkpointDeadline(
        f.manager.begin(otherCapture('independent', independent)),
      ),
    ).toEqual({ queued: false })
  } finally {
    f.storage.release()
    await Promise.allSettled([paused, overlapping])
  }

  expect(await paused).toEqual({ queued: false })
  expect(await overlapping).toEqual({ queued: false })
})

test('external file writes, shell dispatch and restores only wait for an active baseline scan', async () => {
  const f = await checkpointFixture(cleanup)
  const target = join(f.root, 'document')
  const other = join(f.base, 'other')
  const written = join(f.root, 'write.txt')
  await mkdir(other)
  await writeFile(target, 'before')
  await f.manager.begin(f.begin)
  await writeFile(target, 'pause here')
  await f.manager.finish(f.finish)

  const storage = new CheckpointBarrierStorage(
    f.storage.root,
    (text) => text === 'pause here',
  )
  const manager = new CheckpointManager(storage)
  const mock = spyOn(checkpointModule, 'checkpoints').mockReturnValue(manager)
  const app = createApp((_, next) => next())
  const external = otherCapture('external', other)
  const next = otherCapture('next', f.root)
  const paused = manager.begin(next)
  const abort = new AbortController()
  let write: ReturnType<typeof writeWorkspaceFile> | undefined
  let shell: Promise<Response> | undefined
  let restore: ReturnType<typeof manager.restore> | undefined
  try {
    await checkpointDeadline(storage.until(1))
    const context = {
      sessionId: external.sessionId,
      workspaceId: external.workspace.workspaceId,
      workspace: external.workspace,
      allowedPaths: [f.root],
    }
    write = writeWorkspaceFile({
      ...context,
      filePath: written,
      content: 'later',
      signal: abort.signal,
    })
    void write.catch(() => {})
    shell = Promise.resolve(
      app.request('/shell/start', {
        method: 'POST',
        signal: abort.signal,
        body: JSON.stringify({
          ...context,
          cwd: f.root,
          command: 'echo shell released',
        }),
      }),
    )
    restore = manager.restore(f.restore, abort.signal)
    void restore.catch(() => {})

    storage.release()
    expect(await paused).toEqual({ queued: false })
    await checkpointDeadline(write)
    expect(await checkpointDeadline(restore)).toMatchObject({
      summary: { state: 'reverted' },
      conflicts: [],
    })
    const response = await checkpointDeadline(shell)
    expect(response.ok).toBe(true)
    const { jobId } = await response.json() as { jobId: string }
    const poll = () => pollShellJob(jobId, external.sessionId, 0)
    await waitFor(() => poll().status !== 'running')
    expect(poll().chunk).toContain('shell released')
    expect(await readFile(target, 'utf8')).toBe('before')
    expect(await readFile(written, 'utf8')).toBe('later')

    // Forwarded write and restore keep the concurrent capture's diff clean.
    const nextResult = await manager.finish({
      ...f.finish,
      ...next,
      checkpointId: 'next',
    })
    expect(nextResult.publication?.files).toEqual([])
  } finally {
    abort.abort()
    storage.release()
    await Promise.allSettled([paused, write, shell, restore])
    mock.mockRestore()
  }
})

test('session cleanup waits for a live baseline and preserves its blobs', async () => {
  const f = await pausedFixture()
  const capture = f.manager.begin(f.begin)
  let cleanupOperation: Promise<void> | undefined
  try {
    await checkpointDeadline(f.storage.until(1))
    expect(await f.manager.reserved(f.begin.sessionId)).toBe(true)
    cleanupOperation = f.manager.removeSession('unrelated-session')
  } finally {
    f.storage.release()
    await Promise.allSettled([capture, cleanupOperation])
  }
  await cleanupOperation
  expect(await capture).toEqual({ queued: false })
  expect(await f.storage.bytes(digest('pause here'))).toEqual(
    Buffer.from('pause here'),
  )
})

test('a failed baseline save releases its temporary claim and permits retry', async () => {
  const f = await checkpointFixture(cleanup)
  const mock = spyOn(f.storage, 'save').mockRejectedValueOnce(
    new Error('Disk failure'),
  )
  try {
    await expect(f.manager.begin(f.begin)).rejects.toThrow('Disk failure')
    expect(await f.manager.reserved(f.begin.sessionId)).toBe(false)
    expect(await f.manager.begin(f.begin)).toEqual({ queued: false })
  } finally {
    mock.mockRestore()
  }
})

test('immediate and duplicate finalization follow begin and preserve the child delta', async () => {
  const f = await checkpointFixture(cleanup)
  const parent = f.manager.begin(f.begin)
  const sealed = f.manager.finish({
    ...f.finish,
    pendingParticipants: ['child'],
  })
  expect(await parent).toEqual({ queued: false })
  expect((await sealed).released).toBe(false)

  await f.manager.begin({ ...f.begin, participantId: 'child', root: false })
  await writeFile(join(f.root, 'child'), 'content')
  const child = {
    ...f.finish,
    participantId: 'child',
    checkpointId: 'child',
    root: false,
  }
  const results = await Promise.all([
    f.manager.finish(child),
    f.manager.finish(child),
  ])
  expect(results[0]).toEqual(results[1])
  expect(results[0].publication?.files.map((file) => file.path)).toEqual([
    'child',
  ])
  expect(results[0].released).toBe(true)
})

test('extending a capture to an ancestor keeps the first before-state for covered files', async () => {
  const f = await checkpointFixture(cleanup)
  const alreadyCaptured = join(f.root, 'existing.txt')
  const created = join(f.root, 'added.txt')
  await writeFile(alreadyCaptured, 'original')
  await f.manager.begin(f.begin)
  await writeFile(alreadyCaptured, 'after')
  await writeFile(created, 'new')

  const ancestor = otherCapture('ancestor', f.base)
  await f.manager.begin({
    ...f.begin,
    workspace: ancestor.workspace,
    participantId: 'child',
    root: false,
  })
  await f.manager.finish(f.finish)
  const checkpoint = await f.manager.read(f.finish.checkpointId)
  const files = checkpoint?.files ?? []
  expect(
    files.find((file) => file.target === alreadyCaptured)?.before?.hash,
  ).toBe(digest('original'))
  expect(files.find((file) => file.target === created)?.before).toBeUndefined()
  expect(files.find((file) => file.target === created)?.after?.hash).toBe(
    digest('new'),
  )
})

test('simultaneous parent and child finishes publish each change once', async () => {
  const f = await checkpointFixture(cleanup)
  await f.manager.begin(f.begin)
  await f.manager.begin({ ...f.begin, participantId: 'child', root: false })
  await writeFile(join(f.root, 'document'), 'one change')
  const results = await Promise.all([
    f.manager.finish(f.finish),
    f.manager.finish({
      ...f.finish,
      participantId: 'child',
      checkpointId: 'child',
      root: false,
    }),
  ])
  expect(
    results.flatMap(
      (result) => result.publication?.files.map((file) => file.path) ?? [],
    ),
  ).toEqual(['document'])
  expect(results.map((result) => result.released)).toEqual([false, true])
})

test('concurrent turns editing different files in the same directory keep clean checkpoints', async () => {
  const f = await checkpointFixture(cleanup)
  const fileA = join(f.root, 'a.txt')
  const fileB = join(f.root, 'b.txt')
  await writeFile(fileA, 'a0')
  await writeFile(fileB, 'b0')
  const mock = spyOn(checkpointModule, 'checkpoints').mockReturnValue(f.manager)
  try {
    const second = otherCapture('second', f.root)
    expect(await f.manager.begin(f.begin)).toEqual({ queued: false })
    expect(await f.manager.begin(second)).toEqual({ queued: false })

    await writeWorkspaceFile({
      sessionId: f.begin.sessionId,
      workspaceId: f.begin.workspace.workspaceId,
      workspace: f.begin.workspace,
      filePath: 'a.txt',
      content: 'a1',
    })
    await writeWorkspaceFile({
      sessionId: second.sessionId,
      workspaceId: second.workspace.workspaceId,
      workspace: second.workspace,
      filePath: 'b.txt',
      content: 'b1',
    })

    const secondResult = await f.manager.finish({
      ...f.finish,
      ...second,
      checkpointId: 'second-cp',
    })
    expect(secondResult.publication?.files.map((file) => file.path)).toEqual(['b.txt'])
    expect(secondResult.publication?.issues).toEqual([])

    const firstResult = await f.manager.finish(f.finish)
    expect(firstResult.publication?.files.map((file) => file.path)).toEqual(['a.txt'])
    expect(firstResult.publication?.issues).toEqual([])

    expect((await f.manager.restore(f.restore)).conflicts).toEqual([])
    expect(await readFile(fileA, 'utf8')).toBe('a0')
    expect(await readFile(fileB, 'utf8')).toBe('b1')
  } finally {
    mock.mockRestore()
  }
})

test('concurrent edits to the same file flag overlap and restore safely detects conflicts', async () => {
  const f = await checkpointFixture(cleanup)
  const shared = join(f.root, 'shared.txt')
  await writeFile(shared, 'v0')
  const mock = spyOn(checkpointModule, 'checkpoints').mockReturnValue(f.manager)
  try {
    const second = otherCapture('second', f.root)
    await f.manager.begin(f.begin)
    await f.manager.begin(second)

    await writeWorkspaceFile({
      sessionId: f.begin.sessionId,
      workspaceId: f.begin.workspace.workspaceId,
      workspace: f.begin.workspace,
      filePath: 'shared.txt',
      content: 'v1',
    })
    await writeWorkspaceFile({
      sessionId: second.sessionId,
      workspaceId: second.workspace.workspaceId,
      workspace: second.workspace,
      filePath: 'shared.txt',
      content: 'v2',
    })

    const firstResult = await f.manager.finish(f.finish)
    const secondResult = await f.manager.finish({
      ...f.finish,
      ...second,
      checkpointId: 'second-cp',
    })
    expect(firstResult.publication?.issues).toContain(CONCURRENT_OVERLAP_ISSUE)
    expect(secondResult.publication?.issues).toContain(CONCURRENT_OVERLAP_ISSUE)

    // Reverting Turn B succeeds cleanly back to v1; reverting Turn A after another edit conflicts.
    await writeFile(shared, 'external')
    const conflict = await f.manager.restore(f.restore)
    expect(conflict.conflicts).toEqual(['shared.txt'])
    expect(await readFile(shared, 'utf8')).toBe('external')
  } finally {
    mock.mockRestore()
  }
})

test('a finishing shell turn forwards its edits to an open concurrent turn', async () => {
  const f = await checkpointFixture(cleanup)
  const fileA = join(f.root, 'a.txt')
  const fileB = join(f.root, 'b.txt')
  await writeFile(fileA, 'a0')
  await writeFile(fileB, 'b0')
  const second = otherCapture('second', f.root)
  await f.manager.begin(f.begin)
  await f.manager.begin(second)

  // Turn B modifies b.txt via a shell (not file tools) and finishes while Turn A is idle.
  await writeFile(fileB, 'b1')
  const secondResult = await f.manager.finish({
    ...f.finish,
    ...second,
    checkpointId: 'second-cp',
  })
  expect(secondResult.publication?.files.map((file) => file.path)).toEqual(['b.txt'])

  // Turn A later modifies a.txt and finishes with only a.txt in its checkpoint.
  await writeFile(fileA, 'a1')
  const firstResult = await f.manager.finish(f.finish)
  expect(firstResult.publication?.files.map((file) => file.path)).toEqual(['a.txt'])
})

test('direct runAuxiliaryWrite releases checkpoint operations while its subprocess runs', async () => {
  const f = await checkpointFixture(cleanup)
  const mock = spyOn(checkpointModule, 'checkpoints').mockReturnValue(f.manager)
  let releaseCommand: (() => void) | undefined
  let started: (() => void) | undefined
  const commandStarted = new Promise<void>((resolve) => {
    started = resolve
  })
  const commandDone = new Promise<void>((resolve) => {
    releaseCommand = resolve
  })
  try {
    await f.manager.begin(f.begin)
    const aux = runAuxiliaryWrite({
      sessionId: f.begin.sessionId,
      scopes: [{ path: f.root }],
      revalidate: async () => {},
    }, async () => {
      started?.()
      await commandDone
      return 'done'
    })
    await checkpointDeadline(commandStarted)

    // Overlapping begin and finish/settle must not stall on CheckpointOperations.
    const second = otherCapture('second', f.root)
    expect(await checkpointDeadline(f.manager.begin(second))).toEqual({ queued: false })
    const earlyFinish = await checkpointDeadline(f.manager.finish(f.finish))
    expect(earlyFinish.released).toBe(false)

    releaseCommand?.()
    expect(await checkpointDeadline(aux)).toBe('done')
    expect((await f.manager.settle(f.finish.groupId, 'late')).released).toBe(true)
  } finally {
    releaseCommand?.()
    mock.mockRestore()
  }
})

test.skipIf(process.platform === 'win32')(
  'a turn with a running background shell can keep editing files in the same workspace',
  async () => {
    const f = await checkpointFixture(cleanup)
    const target = join(f.root, 'app.txt')
    await writeFile(target, 'v0')
    const mock = spyOn(checkpointModule, 'checkpoints').mockReturnValue(f.manager)
    const app = createApp((_, next) => next())
    let jobId = ''
    try {
      await f.manager.begin(f.begin)
      const response = await app.request('/shell/start', {
        method: 'POST',
        body: JSON.stringify({
          sessionId: f.begin.sessionId,
          workspaceId: f.begin.workspace.workspaceId,
          workspace: f.begin.workspace,
          cwd: f.root,
          command: 'echo ready; sleep 60',
          background: true,
        }),
      })
      expect(response.ok).toBe(true)
      jobId = ((await response.json()) as { jobId: string }).jobId
      const poll = () => pollShellJob(jobId, f.begin.sessionId, 0)
      await waitFor(() => poll().chunk.includes('ready'))

      await checkpointDeadline(editWorkspaceFile({
        sessionId: f.begin.sessionId,
        workspaceId: f.begin.workspace.workspaceId,
        workspace: f.begin.workspace,
        filePath: 'app.txt',
        edits: [{ oldText: 'v0', newText: 'v1' }],
      }))
      expect(await readFile(target, 'utf8')).toBe('v1')
    } finally {
      if (jobId) {
        killShellJob(jobId, f.begin.sessionId)
        await waitFor(() =>
          pollShellJob(jobId, f.begin.sessionId, 0).status !== 'running'
        )
      }
      mock.mockRestore()
    }
  },
)
