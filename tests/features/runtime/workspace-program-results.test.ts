import { deleteVersions } from '@cv/convex/model/messageContents'
import { resolvePart } from '@cv/convex/model/stream/historyContent'
import { programHistory, programHistoryTools } from '@cv/convex/model/workspaceProgram/history'
import { savedProgramResult } from '@cv/convex/model/workspaceProgram/resultRecords'
import { PROGRAM_LIMITS } from '@cv/core/workspace/program'
import { convertToModelMessages, tool, type UIMessage } from 'ai'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { z } from 'zod'
import { startProgramSidecar } from '~/tests/helpers/program-sidecar'
import { programResultFixture } from '~/tests/helpers/workspace-program-results'

let server: Awaited<ReturnType<typeof startProgramSidecar>>
const previous = {
  url: process.env.SIDECAR_URL,
  secret: process.env.SIDECAR_SECRET,
}

async function start() {
  server = await startProgramSidecar()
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
  const f = programResultFixture()
  const text = 'a' + 'é'.repeat(PROGRAM_LIMITS.payload / 4 - 1) + 'b'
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
    bytes: PROGRAM_LIMITS.payload + 7,
  })
  expect(Buffer.byteLength(result.preview)).toBe(PROGRAM_LIMITS.resultPreview - 1)
  expect(original.startsWith(result.preview)).toBe(true)
  expect(await f.blobs.get(first.parent().outputRef!)?.text()).toBe(original)
  expect(f.rows('programResults')).toHaveLength(1)

  const part = await resolvePart(f.context(first.content), first.parent(),
    'assistant', {} as Parameters<typeof resolvePart>[3])
  const parts = [part] as UIMessage['parts']
  const replay = await convertToModelMessages([{
    role: 'assistant',
    parts: programHistory(parts),
  }], { tools: programHistoryTools() })
  const message = JSON.stringify(replay.at(-1))
  expect(message).toContain('result_saved')
  expect(message).not.toContain(first.parent().outputRef!)
  expect(message.length).toBeLessThan(4 * 1024)
})

test(
  'loads a result over 1 MiB after restart, saves a derived value, and enforces session ownership',
  async () => {
    const f = programResultFixture()
    const size = PROGRAM_LIMITS.savedResult - 2
    f.faults.afterCommit = 2
    const first = f.run(`return 'x'.repeat(${size})`)
    expect(await first.result).toBe('settled')
    expect(f.faults.afterCommit).toBe(0)
    expect(f.rows('programResults')).toHaveLength(1)
    expect(f.blobs.size).toBe(1)
    expect(f.blobs.get(first.parent().outputRef!)?.size).toBe(
      PROGRAM_LIMITS.savedResult,
    )
    expect(await f.blobs.get(first.parent().outputRef!)?.text())
      .toBe(JSON.stringify('x'.repeat(size)))

    const foreign = f.run('return await results.load("r1")', {}, 'child')
    expect(await foreign.result).toBe('settled')
    expect(foreign.parent().errorText).toContain(
      'Saved execute result is unavailable',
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
    expect(await savedProgramResult(f.ctx, { ...derived.execution, id: 'r1' }))
      .toBeNull()
    expect(await savedProgramResult(f.ctx, { ...derived.execution, id: 'r2' }))
      .not.toBeNull()
  },
  30_000,
)

test('returns inline JSON at the exact limit and reports results over the save limit', async () => {
  const f = programResultFixture()
  const inline = f.run(`return 'x'.repeat(${PROGRAM_LIMITS.payload - 2})`)
  expect(await inline.result).toBe('settled')
  expect(f.blobs.size).toBe(1) // The existing journal offloads large inline transcripts.
  const inlineJson = JSON.stringify('x'.repeat(PROGRAM_LIMITS.payload - 2))
  expect(await f.blobs.get(inline.parent().outputRef!)?.text())
    .toBe(JSON.stringify(inlineJson))
  expect(f.rows('programResults')).toHaveLength(0)

  const tooLarge = f.run(`return 'x'.repeat(${PROGRAM_LIMITS.savedResult - 1})`)
  expect(await tooLarge.result).toBe('settled')
  expect(JSON.parse(String(tooLarge.parent().output))).toMatchObject({
    status: 'result_omitted',
    bytes: PROGRAM_LIMITS.savedResult + 1,
    limitBytes: PROGRAM_LIMITS.savedResult,
  })
  expect(f.rows('programResults')).toHaveLength(0)
})

test('reports an unsaved result when storage fails both attempts', async () => {
  const f = programResultFixture()
  f.faults.store = 2
  const bytes = PROGRAM_LIMITS.payload + 2
  const program = f.run(`return 'x'.repeat(${PROGRAM_LIMITS.payload})`)
  expect(await program.result).toBe('settled')
  expect(f.faults.store).toBe(0)
  expect(JSON.parse(String(program.parent().output))).toMatchObject({
    status: 'result_unavailable',
    bytes,
    message: expect.stringContaining('Completed tools may already have run'),
  })
  expect(f.rows('programResults')).toHaveLength(0)
  expect(program.parent().outputRef).toBeUndefined()
})
