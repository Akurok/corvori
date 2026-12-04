import { deleteVersions } from '@cv/convex/model/messageContents'
import { resolvePart } from '@cv/convex/model/stream/historyContent'
import { cleanUpOffloadedOutputs } from '@cv/convex/model/stream/lifecycleCleanup'
import { execHistory, execHistoryTools } from '@cv/convex/model/workspaceExec/history'
import { savedExecResult } from '@cv/convex/model/workspaceExec/resultRecords'
import { EXEC_LIMITS } from '@cv/core/workspace/exec'
import { convertToModelMessages, tool, type UIMessage } from 'ai'
import { afterAll, beforeAll, expect, test } from 'bun:test'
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

test('enforces the cumulative UTF-8 store budget and publishes no ID for a failed save', async () => {
  const f = execResultFixture()
  f.faults.store = 2
  const value = `'é'.repeat(${(EXEC_LIMITS.savedResult - 2) / 2})`
  const failed = f.run(`return await results.store(${value})`)
  expect(await failed.result).toBe('settled')
  expect(failed.parent().errorText).toContain('Could not save the exec result')
  expect(f.rows('execResults')).toHaveLength(0)

  const script = f.run(`
    const id = await results.store(${value});
    try { await results.store(null); } catch (error) {
      return { id, error: error.message };
    }
  `)
  expect(await script.result).toBe('settled')
  expect(JSON.parse(String(script.parent().output))).toEqual({
    id: 'r1', error: 'Stored exec results exceed the 4 MiB store limit',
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
