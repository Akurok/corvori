import { deleteVersions } from '@cv/convex/model/messageContents'
import { resolvePart } from '@cv/convex/model/stream/historyContent'
import { cleanUpOffloadedOutputs } from '@cv/convex/model/stream/lifecycleCleanup'
import { execHistory, execHistoryTools } from '@cv/convex/model/workspaceExec/history'
import { savedExecResult } from '@cv/convex/model/workspaceExec/resultRecords'
import { EXEC_LIMITS } from '@cv/core/workspace/exec'
import { convertToModelMessages, tool, type UIMessage } from 'ai'
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
import { z } from 'zod'
import { startExecSidecar } from '~/tests/helpers/exec-sidecar'
import { execResultFixture } from '~/tests/helpers/workspace-exec-results'

let server: Awaited<ReturnType<typeof startExecSidecar>>
const previous = {
  url: process.env.SIDECAR_URL,
  secret: process.env.SIDECAR_SECRET,
}

async function start() {
  server = await startExecSidecar()
  process.env.SIDECAR_URL = server.url
  process.env.SIDECAR_SECRET = server.secret
}

beforeAll(start, 30_000)
afterAll(async () => {
  if (previous.url === undefined) delete process.env.SIDECAR_URL
  else process.env.SIDECAR_URL = previous.url
  if (previous.secret === undefined) delete process.env.SIDECAR_SECRET
  else process.env.SIDECAR_SECRET = previous.secret
  await server?.close()
})

test('preserves a multibyte return seven bytes over the inline limit across save retries', async () => {
  const f = execResultFixture()
  const text = 'a' + 'é'.repeat(EXEC_LIMITS.payload / 4 - 1) + 'b'
  const fetched: string[] = []
  f.faults.store = 1
  const first = f.run(
    `return await Promise.all(['one', 'two'].map(url => tools.web_fetch({ url })))`,
    {
      web_fetch: tool({
        inputSchema: z.object({ url: z.string() }),
        execute: async ({ url }) => {
          fetched.push(url)
          return text
        },
      }),
    },
  )

  expect(await first.result).toBe('settled')
  expect(f.faults.store).toBe(0)
  expect(fetched.sort()).toEqual(['one', 'two'])
  expect(first.content.parts.slice(1).map(part => part.state))
    .toEqual(['output-available', 'output-available'])
  const result = JSON.parse(String(first.parent().output))
  const original = JSON.stringify([text, text])
  expect(result).toMatchObject({
    status: 'result_saved',
    id: 'r1',
    bytes: EXEC_LIMITS.payload + 7,
  })
  expect(Buffer.byteLength(result.preview)).toBe(EXEC_LIMITS.resultPreview - 1)
  expect(original.startsWith(result.preview)).toBe(true)
  expect(await f.blobs.get(first.parent().outputRef!)?.text()).toBe(original)
  expect(f.rows('execResults')).toHaveLength(1)

  const part = await resolvePart(f.context(first.content), first.parent(),
    'assistant', {} as Parameters<typeof resolvePart>[3])
  const parts = [part] as UIMessage['parts']
  const replay = await convertToModelMessages([{
    role: 'assistant',
    parts: execHistory(parts),
  }], { tools: execHistoryTools() })
  const message = JSON.stringify(replay.at(-1))
  expect(message).toContain('result_saved')
  expect(message).not.toContain(first.parent().outputRef!)
  expect(message.length).toBeLessThan(4 * 1024)
})

test(
  'loads a result over 1 MiB after restart, saves a derived value, and enforces session ownership',
  async () => {
    const f = execResultFixture()
    const size = EXEC_LIMITS.savedResult - 2
    f.faults.afterCommit = 2
    const first = f.run(`return 'x'.repeat(${size})`)
    expect(await first.result).toBe('settled')
    expect(f.faults.afterCommit).toBe(0)
    expect(f.rows('execResults')).toHaveLength(1)
    expect(f.blobs.size).toBe(1)
    expect(f.blobs.get(first.parent().outputRef!)?.size).toBe(
      EXEC_LIMITS.savedResult,
    )
    expect(await f.blobs.get(first.parent().outputRef!)?.text())
      .toBe(JSON.stringify('x'.repeat(size)))

    const foreign = f.run('return await results.load("r1")', {}, 'child')
    expect(await foreign.result).toBe('settled')
    expect(foreign.parent().errorText).toContain(
      'Saved exec result is unavailable',
    )

    await server.close()
    await start()

    const derived = f.run(`
    const value = await results.load("r1")
    if (value.length !== ${size}) throw new Error("Incomplete load")
    return value.slice(0, 1024 * 1024).replace(/^./, "y")
  `)
    expect(await derived.result).toBe('settled')
    expect(JSON.parse(String(derived.parent().output))).toMatchObject({
      status: 'result_saved',
      id: 'r2',
      bytes: 1024 * 1024 + 2,
    })

    const repeated = f.run(
      'await results.load("r1"); return await results.load("r2")',
    )
    expect(await repeated.result).toBe('settled')
    expect(repeated.parent().errorText).toContain('4 MiB load limit')

    await deleteVersions(f.ctx, first.content.messageId as never)
    expect(f.deletedStorage).toContain(first.parent().outputRef!)
    expect(await savedExecResult(f.ctx, { ...derived.execution, id: 'r1' }))
      .toBeNull()
    expect(await savedExecResult(f.ctx, { ...derived.execution, id: 'r2' }))
      .not.toBeNull()
  },
  30_000,
)

test('budgets parallel loads in request order and skips reads that exceed it', async () => {
  const f = execResultFixture()
  const length = (EXEC_LIMITS.savedResult - 2) / 2
  const full = f.run(`return await results.store('é'.repeat(${length}))`)
  expect(await full.result).toBe('settled')
  const small = f.run('return await results.store("small")')
  expect(await small.result).toBe('settled')
  const fullBlob = full.parent().storedExecResults![0]!.storageId
  const smallBlob = small.parent().storedExecResults![0]!.storageId
  const [historyPart] = execHistory(full.content.parts as UIMessage['parts'])
  expect(historyPart).toMatchObject({
    output: { text: JSON.stringify({ result: 'r1', savedResultIds: ['r1'] }) },
  })

  const started = Promise.withResolvers<void>()
  const unblock = Promise.withResolvers<void>()
  const independent = Promise.withResolvers<void>()
  const read = f.storage.get
  const get = spyOn(f.storage, 'get').mockImplementation(async id => {
    if (id === fullBlob) {
      started.resolve()
      await unblock.promise
    }
    return read(id)
  })
  const parallel = `
    const describe = ({status, value, reason}) => status === 'fulfilled'
      ? value.length : [reason instanceof Error, reason.message];
  `
  try {
    const first = f.run(`${parallel}
      const pending = Promise.allSettled([results.load('r1'), results.load('r2')]);
      await tools.web_fetch({});
      return (await pending).map(describe);
    `, {
      web_fetch: tool({
        inputSchema: z.object({}),
        execute: async () => independent.resolve(),
      }),
    })
    try {
      await Promise.race([
        Promise.all([started.promise, independent.promise]),
        first.result.then(() => { throw new Error('Script settled before both calls started') }),
      ])
      expect(get.mock.calls).toEqual([[fullBlob]])
    } finally {
      unblock.resolve()
      await first.result
    }
    const overBudget = [true, 'Saved exec results exceed the 4 MiB load limit']
    expect(JSON.parse(String(first.parent().output))).toEqual([length, overBudget])
    expect(get.mock.calls).toEqual([[fullBlob]])

    get.mockClear()
    const reverse = f.run(`${parallel}
      const values = await Promise.allSettled([results.load('r2'), results.load('r1')]);
      return values.map(describe);
    `)
    expect(await reverse.result).toBe('settled')
    expect(JSON.parse(String(reverse.parent().output))).toEqual([5, overBudget])
    expect(get.mock.calls).toEqual([[smallBlob]])

    f.blobs.delete(fullBlob)
    const missing = f.run(`${parallel}
      const values = await Promise.allSettled([results.load('r1'), results.load('r2')]);
      return values.map(describe);
    `)
    expect(await missing.result).toBe('settled')
    expect(JSON.parse(String(missing.parent().output)))
      .toEqual([[true, 'Saved exec result is unavailable'], 5])
  } finally {
    get.mockRestore()
  }
})

test('returns inline JSON at the exact limit and reports results over the save limit', async () => {
  const f = execResultFixture()
  const inline = f.run(`return 'x'.repeat(${EXEC_LIMITS.payload - 2})`)
  expect(await inline.result).toBe('settled')
  expect(f.blobs.size).toBe(1) // The existing journal offloads large inline transcripts.
  const inlineJson = JSON.stringify('x'.repeat(EXEC_LIMITS.payload - 2))
  expect(await f.blobs.get(inline.parent().outputRef!)?.text())
    .toBe(JSON.stringify(inlineJson))
  expect(f.rows('execResults')).toHaveLength(0)

  const tooLarge = f.run(`return 'x'.repeat(${EXEC_LIMITS.savedResult - 1})`)
  expect(await tooLarge.result).toBe('settled')
  expect(JSON.parse(String(tooLarge.parent().output))).toMatchObject({
    status: 'result_omitted',
    bytes: EXEC_LIMITS.savedResult + 1,
    limitBytes: EXEC_LIMITS.savedResult,
  })
  expect(f.rows('execResults')).toHaveLength(0)
})

test('reports an unsaved result when storage fails both attempts', async () => {
  const f = execResultFixture()
  f.faults.store = 2
  const bytes = EXEC_LIMITS.payload + 2
  const script = f.run(`return 'x'.repeat(${EXEC_LIMITS.payload})`)
  expect(await script.result).toBe('settled')
  expect(f.faults.store).toBe(0)
  expect(JSON.parse(String(script.parent().output))).toMatchObject({
    status: 'result_unavailable',
    bytes,
    message: expect.stringContaining('Completed tools may already have run'),
  })
  expect(f.rows('execResults')).toHaveLength(0)
  expect(script.parent().outputRef).toBeUndefined()
})

test('stores snapshots, retries once per call, and preserves IDs after a later script error', async () => {
  const f = execResultFixture()
  f.faults.store = 1
  f.faults.afterCommit = 1
  let executions = 0
  const first = f.run(`
    const text = await tools.web_fetch({ url: 'fixture' });
    const saved = await results.store(text.repeat(50));
    const value = { count: 7 };
    const [snapshot] = await Promise.all([
      results.store(value), results.store(false),
    ]);
    value.count = 8;
    if ((await results.load(snapshot)).count !== 7) throw new Error('Bad snapshot');
    if (saved !== 'r1') throw new Error('Bad saved ID');
    throw new Error('script ended after saving');
  `, {
    web_fetch: tool({
      inputSchema: z.object({ url: z.string() }),
      execute: async () => {
        executions++
        return 'é'.repeat(3_000)
      },
    }),
  })
  expect(await first.result).toBe('settled')
  expect(f.faults).toEqual({ store: 0, afterCommit: 0 })
  expect(executions).toBe(1)
  expect(first.parent().errorText).toContain('script ended after saving')
  const refs = first.parent().storedExecResults!
  expect(refs.map(ref => ref.number)).toEqual([1, 2, 3])
  expect(f.rows('execResults')).toHaveLength(3)
  expect(await f.blobs.get(refs[0]!.storageId)?.text())
    .toBe(JSON.stringify('é'.repeat(150_000)))
  await cleanUpOffloadedOutputs(f.ctx, first.execution.streamId)
  expect(f.deletedStorage).toEqual([])

  const replay = await convertToModelMessages([{
    role: 'assistant',
    parts: execHistory(first.content.parts as UIMessage['parts']),
  }], { tools: execHistoryTools() })
  const message = JSON.stringify(replay.at(-1))
  expect(message).toContain('savedResultIds')
  expect(message).toContain('r1')
  expect(message).not.toContain(refs[0]!.storageId)
  expect(message.length).toBeLessThan(3_000)

  const otherSession = f.run('return await results.load("r1")', {}, 'child')
  expect(await otherSession.result).toBe('settled')
  expect(otherSession.parent().errorText).toContain('Saved exec result is unavailable')

  await server.close()
  await start()

  const later = f.run('return (await results.load("r1")).length')
  expect(await later.result).toBe('settled')
  expect(later.parent().output).toBe('150000')
  await deleteVersions(f.ctx, first.content.messageId as never)
  expect(f.deletedStorage).toEqual(refs.map(ref => ref.storageId))
  expect(await savedExecResult(f.ctx, { ...later.execution, id: 'r1' })).toBeNull()
})

test.each(['success', 'failure'] as const)(
  'allows the second store to finish first when the first ends in %s',
  async outcome => {
    const f = execResultFixture()
    const release = Promise.withResolvers<void>()
    const secondSaved = Promise.withResolvers<string>()
    const write = f.storage.store
    const store = spyOn(f.storage, 'store').mockImplementation(async blob => {
      if (await blob.text() === '"first"') {
        await release.promise
        if (outcome === 'failure') throw new Error('Simulated unavailable storage')
      }
      return write(blob)
    })
    const script = f.run(`
      const first = results.store('first').then(async id => [id, await results.load(id)]);
      const second = results.store('second').then(async id => {
        await tools.web_fetch({ id });
        return [id, await results.load(id)];
      });
      const settled = await Promise.allSettled([first, second]);
      return settled.map(({ status, value, reason }) => status === 'fulfilled'
        ? value : [reason instanceof Error, reason.message]);
    `, {
      web_fetch: tool({
        inputSchema: z.object({ id: z.string() }),
        execute: async ({ id }) => secondSaved.resolve(id),
      }),
    })
    const timeout = setTimeout(() => {
      secondSaved.reject(new Error('The second store did not finish in parallel'))
    }, 5000)
    try {
      const id = await Promise.race([
        secondSaved.promise,
        script.result.then(() => { throw new Error('Script settled before the second save') }),
      ])
      expect(id).toBe('r2')
      expect(await savedExecResult(f.ctx, { ...script.execution, id: 'r1' })).toBeNull()
    } finally {
      clearTimeout(timeout)
      release.resolve()
      await script.result.finally(() => store.mockRestore())
    }

    const first = outcome === 'success' ? ['r1', 'first'] : [true, 'Could not save the exec result']
    const savedResultIds = outcome === 'success' ? ['r1', 'r2'] : ['r2']
    const [historyPart] = execHistory(script.content.parts as UIMessage['parts'])
    expect(historyPart).toMatchObject({
      output: { text: JSON.stringify({ result: [first, ['r2', 'second']], savedResultIds }) },
    })
    expect(f.rows('execResults')).toHaveLength(savedResultIds.length)
  },
  15_000,
)

test('enforces the cumulative UTF-8 store budget and leaves a gap for a failed save', async () => {
  const f = execResultFixture()
  f.faults.store = 2
  const value = `'é'.repeat(${(EXEC_LIMITS.savedResult - 2) / 2})`
  const failed = f.run(`
    const errors = await Promise.allSettled([
      results.load('bad'), results.load('r999'), results.store(${value}),
      tools.unavailable({}),
    ]);
    return errors.map(({ reason }) => [reason instanceof Error, reason?.message]);
  `)
  expect(await failed.result).toBe('settled')
  expect(JSON.parse(String(failed.parent().output))).toEqual([
    [true, 'Saved exec result is unavailable'],
    [true, 'Saved exec result is unavailable'],
    [true, 'Could not save the exec result'],
    [true, 'Tool is no longer available'],
  ])
  expect(f.rows('execResults')).toHaveLength(0)

  const script = f.run(`
    const id = await results.store(${value});
    try { await results.store(null); } catch (error) {
      return { id, error: error.message };
    }
  `)
  expect(await script.result).toBe('settled')
  expect(JSON.parse(String(script.parent().output))).toEqual({
    id: 'r2', error: 'Stored exec results exceed the 4 MiB store limit',
  })
  expect(f.rows('execResults')).toHaveLength(1)
  expect(f.blobs.get(script.parent().storedExecResults![0]!.storageId)?.size)
    .toBe(EXEC_LIMITS.savedResult)
})

test('explicit stores and large returns from the same script get distinct IDs', async () => {
  const f = execResultFixture()
  const script = f.run(`
    await results.store({ count: 7 });
    return 'x'.repeat(${EXEC_LIMITS.payload});
  `)
  expect(await script.result).toBe('settled')
  expect(script.parent().storedExecResults?.map(ref => ref.number)).toEqual([1])
  expect(JSON.parse(String(script.parent().output))).toMatchObject({
    status: 'result_saved', id: 'r2',
  })
  const later = f.run(`
    const snapshot = await results.load('r1');
    const returned = await results.load('r2');
    return { count: snapshot.count, length: returned.length };
  `)
  expect(await later.result).toBe('settled')
  expect(JSON.parse(String(later.parent().output))).toEqual({
    count: 7, length: EXEC_LIMITS.payload,
  })
})
