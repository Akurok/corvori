import { patchToolApproval } from '@cv/convex/model/chat/approvals'
import { consumeProviderStep } from '@cv/convex/model/stream/engineStep'
import { toolDefinitions } from '@cv/convex/model/tool/definitions'
import { createEditFileTool, createReadFileTool } from '@cv/convex/model/tool/files'
import { createProgramTool, programDefinitions } from '@cv/convex/model/tool/programDefinition'
import { mergeProgramDecisions } from '@cv/convex/model/workspaceProgram/approval'
import { resumeWorkspaceProgram } from '@cv/convex/model/workspaceProgram/engine'
import { programHistory, programHistoryTools } from '@cv/convex/model/workspaceProgram/history'
import type { CellPart } from '@cv/convex/model/workspaceProgram/parts'
import { convertToModelMessages, tool, type ToolSet, type UIMessage } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { afterAll, beforeAll, expect, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { convexToJson, jsonToConvex, type Value } from 'convex/values'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { startProgramSidecar } from '~/tests/helpers/program-sidecar'

type Setup = Parameters<typeof resumeWorkspaceProgram>[2]
type Ctx = Parameters<typeof resumeWorkspaceProgram>[0]
let server: Awaited<ReturnType<typeof startProgramSidecar>>
const previousSecret = process.env.SIDECAR_SECRET
const previous = process.env.SIDECAR_URL
beforeAll(async () => {
  server = await startProgramSidecar()
  process.env.SIDECAR_URL = server.url
  process.env.SIDECAR_SECRET = server.secret
})
afterAll(async () => {
  if (previous === undefined) delete process.env.SIDECAR_URL
  else process.env.SIDECAR_URL = previous
  if (previousSecret === undefined) delete process.env.SIDECAR_SECRET
  else process.env.SIDECAR_SECRET = previousSecret
  await server?.close()
})

async function fixture(
  code: string,
  tools: ToolSet,
  overrides: Partial<Setup> = {},
  onSave?: (parts: CellPart[]) => void,
) {
  const id = crypto.randomUUID()
  const definitions = await toolDefinitions(tools)
  const wireDefinitions = programDefinitions(definitions)
  expect(wireDefinitions.map(entry => entry.name)).toEqual(['execute'])
  const runtime = {
    tools: {
      ...tools,
      execute: await createProgramTool(wireDefinitions[0].description!),
    },
    current: { names: Object.keys(tools), definitions },
    frozen: { names: Object.keys(tools), definitions },
    wireDefinitions,
    wireCalls: new Map(),
    assertAccess: async () => {},
  }
  const snapshots: CellPart[][] = []
  let parts: CellPart[] = []
  const ctx = {
    runQuery: async (ref: Parameters<typeof getFunctionName>[0]) =>
      getFunctionName(ref) === 'streams:_programDecisions'
        ? parts.filter(part =>
          part.state === 'approval-responded' || part.state === 'output-denied'
        )
        : true,
    runMutation: async (
      ref: Parameters<typeof getFunctionName>[0],
      args: { parts?: CellPart[] },
    ) => {
      if (getFunctionName(ref) === 'streams:_patchMessage') {
        parts = jsonToConvex(
          convexToJson(mergeProgramDecisions(parts, args.parts!) as Value),
        ) as CellPart[]
        snapshots.push(parts)
        onSave?.(parts)
      }
      return true
    },
    storage: { store: async () => 'blob' },
  } as unknown as Ctx
  const model = new MockLanguageModelV4({
    doStream: async ({ tools }) => {
      expect(tools?.map(entry => entry.name)).toEqual(['execute'])
      return {
        stream: new ReadableStream({
          start(c) {
            c.enqueue({ type: 'stream-start', warnings: [] })
            c.enqueue({
              type: 'tool-call',
              toolName: 'execute',
              toolCallId: id,
              input: JSON.stringify({ code }),
            })
            c.enqueue({
              type: 'finish',
              finishReason: { unified: 'tool-calls', raw: undefined },
              usage: {
                inputTokens: {
                  total: 1,
                  noCache: 1,
                  cacheRead: 0,
                  cacheWrite: 0,
                },
                outputTokens: { total: 1, text: 1, reasoning: 0 },
              },
            })
            c.close()
          },
        }),
      }
    },
  })
  const setup = {
    stream: { sessionId: 'session', command: { kind: 'invoke' } },
    agent: {},
    output: { _id: 'message', role: 'assistant', parts: [] },
    toolRuntime: runtime,
    tools: runtime.tools,
    resolved: { languageModel: model },
    messages: [{ role: 'user', content: 'Use workspace tools' }],
    requestLog: {},
    ...overrides,
  } as unknown as Setup
  const execution = { streamId: 'stream' as never, generation: 1 }
  const result = await consumeProviderStep(ctx, execution, setup,
    Date.now() + 30_000)
  expect(result.shouldContinue).toBe(true)
  return {
    id,
    snapshots,
    parts: () => parts,
    program: () => parts.find(part => part.type === 'tool-execute')!,
    runtime,
    decide(name: string, approved: boolean) {
      const part = parts.find(part =>
        part.type === 'tool-' + name && part.state === 'approval-requested'
      )!
      parts = patchToolApproval(parts, {
        toolCallId: part.toolCallId!,
        approved,
      }).parts as CellPart[]
    },
    run: () =>
      resumeWorkspaceProgram(ctx, execution, {
        ...setup,
        output: { ...setup.output, parts },
      }, Date.now() + 30_000),
  }
}

const input = z.object({ path: z.string() })
test('streams normal children, parks and resumes independent decisions, and replays only the program result', async () => {
  const writes: string[] = []
  const tools = {
    read_file: tool({
      inputSchema: input,
      execute: async ({ path }) => path.toUpperCase(),
    }),
    edit_file: tool({
      inputSchema: input,
      needsApproval: true,
      execute: async ({ path }) => {
        writes.push(path)
        return 'edited'
      },
    }),
    shell: tool({
      inputSchema: z.object({ command: z.string(), description: z.string() }),
      needsApproval: true,
      execute: async function*() {
        yield { text: 'progress' }
        yield { text: 'done' }
      },
    }),
  }
  const f = await fixture(`
    const [a, b] = await Promise.all(['one','two'].map(path => tools.read_file({path})))
    const decisions = await Promise.allSettled([tools.edit_file({path:a}), tools.shell({command:'pwd',description:b})])
    return [a, b, decisions.map(x => x.status)]
  `, tools)
  expect(await f.run()).toBe('approval')
  expect(f.parts().filter(part => part.state === 'approval-requested'))
    .toHaveLength(2)
  f.decide('shell', true)
  expect(await f.run()).toBe('approval')
  expect(
    f.snapshots.some(parts =>
      parts.some(part => part.type === 'tool-shell' && part.preliminary)
    ),
  ).toBe(true)
  f.decide('edit_file', false)
  expect(await f.run()).toBe('settled')
  expect(writes).toEqual([])
  expect(await f.run()).toBe('none')
  const message: UIMessage = {
    id: 'm',
    role: 'assistant',
    parts: programHistory(f.parts() as UIMessage['parts']),
  }
  const replay = await convertToModelMessages([message], {
    tools: programHistoryTools(),
  })
  expect(message.parts.filter(part => part.type.startsWith('tool-')))
    .toHaveLength(1)
  expect(JSON.stringify(replay.at(-1))).toContain('fulfilled')
  expect(JSON.stringify(replay.at(-1))).toContain('rejected')
})

test('revocation and boot loss after approval do not dispatch or repeat a write', async () => {
  let writes = 0
  const tools = {
    write_file: tool({
      inputSchema: input,
      needsApproval: true,
      execute: async () => ++writes,
    }),
  }
  for (const lost of [false, true]) {
    const f = await fixture('return await tools.write_file({path:"test"})',
      tools)
    expect(await f.run()).toBe('approval')
    f.decide('write_file', true)
    if (lost) {
      const parent = f.parts().find(part => part.type === 'tool-execute')!
      await fetch(server.url + '/workspace/programs/cancel', {
        method: 'POST',
        headers: {
          'content-type': 'application/json',
          Authorization: 'Bearer ' + server.secret,
        },
        body: JSON.stringify({
          id: parent.cellId,
          bootId: parent.bootId,
        }),
      })
    } else {
      f.runtime.assertAccess = async () => {
        throw new Error('Workspace access revoked')
      }
    }
    expect(await f.run()).toBe('settled')
    expect(f.parts().find(part => part.type === 'tool-execute')?.state).toBe(
      'output-error',
    )
  }
  expect(writes).toBe(0)
})

test('caps concurrent dispatches and preserves issue order', async () => {
  const ready = Promise.withResolvers<void>()
  let active = 0
  let peak = 0
  const read_file = tool({
    inputSchema: input,
    execute: async ({ path }) => {
      peak = Math.max(peak, ++active)
      if (active === 8) ready.resolve()
      await ready.promise
      active--
      return path
    },
  })
  const f = await fixture(
    'return await Promise.all(Array.from({length: 12}, (_, i) => tools.read_file({path: String(i)})))',
    { read_file },
  )
  expect(await f.run()).toBe('settled')
  expect(peak).toBe(8)
  const paths = Array.from({ length: 12 }, (_, i) => String(i))
  expect(f.parts().filter(part => part.programId).map(part => part.input))
    .toEqual(paths.map(path => ({ path })))
  expect(f.program().output).toBe(JSON.stringify(paths))
})

test('keeps host APIs out of the guest and bounds invalid, detached and excess calls', async () => {
  let dispatched = 0
  const read_file = tool({
    inputSchema: input,
    execute: async () => ++dispatched,
  })
  const safe = await fixture(
    'return [typeof process, typeof fetch, typeof require, typeof dispatch, typeof tools.shell]',
    { read_file },
  )
  expect(await safe.run()).toBe('settled')
  expect(JSON.parse(String(safe.program().output))).toEqual(
    Array(5).fill('undefined'),
  )
  for (const code of [
    'tools.read_file({path:"orphan"})',
    'return await tools.read_file({$invalid: true})',
    'return await Promise.all(Array.from({length:65}, () => tools.read_file({path:"excess"})))',
    'while (true) {}',
  ]) {
    const invalid = await fixture(code, { read_file })
    expect(await invalid.run()).toBe('settled')
    expect(invalid.program().state).toBe('output-error')
  }
  expect(dispatched).toBe(0)
})

test('replays nested images and notes without manufacturing an outer approval', async () => {
  const source = [
    {
      type: 'tool-execute',
      bootId: 'boot',
      toolCallId: 'p',
      state: 'output-available',
      input: { code: 'return {}' },
      output: '{"$key":42}',
    },
    {
      type: 'tool-read_file',
      toolCallId: 'c',
      programId: 'p',
      state: 'output-available',
      output: { kind: 'image', mediaType: 'image/png', base64: 'cGl4ZWxz' },
      approval: { id: 'a', approved: true, note: 'Inspect the chart' },
    },
  ] as unknown as UIMessage['parts']
  const message: UIMessage = {
    id: 'm',
    role: 'assistant',
    parts: programHistory(source),
  }
  const { collectApprovalNotes } = await import(
    '@cv/convex/model/stream/historyApprovals'
  )
  expect(collectApprovalNotes([message]).get('p')).toBe('Inspect the chart')
  const replay = await convertToModelMessages([message], {
    tools: programHistoryTools(),
  })
  const serialized = JSON.stringify(replay)
  expect(serialized).toContain('cGl4ZWxz')
  expect(serialized).toContain('$key')
  expect(serialized).not.toContain('tool-approval-request')
})

test('reads a real workspace file and applies its previewed edit only after approval', async () => {
  const path = join(server.dir, 'project')
  await mkdir(path)
  await writeFile(join(path, 'note.txt'), 'first line\n')
  const workspace = {
    workspaceId: 'project',
    path,
    label: 'Project',
    sources: [{ id: 'project', label: 'Project', path }],
  }
  const context = {
    sessionId: 'session' as never,
    ownerId: 'session' as never,
    workspaceId: 'project',
    workspace,
  }
  const f = await fixture(`
    const text = await tools.read_file({path:'note.txt'})
    if (!text.includes('first line')) throw Error('Missing input')
    await tools.edit_file({path:'note.txt', edits:[{oldText:'first line', newText:'second line'}]})
    return (await tools.read_file({path:'note.txt'})).includes('second line')
  `, {
    read_file: await createReadFileTool(context),
    edit_file: await createEditFileTool(context),
  }, { workspace, workspaceSessionId: context.sessionId })
  expect(await f.run()).toBe('approval')
  expect(await readFile(join(path, 'note.txt'), 'utf8')).toBe('first line\n')
  expect(f.parts().find(part => part.type === 'tool-edit_file')).toMatchObject({
    previewDiff: expect.stringContaining('+second line'),
  })
  f.decide('edit_file', true)
  expect(await f.run()).toBe('settled')
  expect(f.program().output).toBe('true')
  expect(await readFile(join(path, 'note.txt'), 'utf8')).toBe('second line\n')
})

test('a child can be approved while an independent read is still running', async () => {
  const review = Promise.withResolvers<void>()
  const read = Promise.withResolvers<string>()
  const edited = Promise.withResolvers<void>()
  let count = 0
  const f = await fixture(
    "return await Promise.all([tools.read_file({path:'a'}), tools.edit_file({path:'b'})])",
    {
      read_file: tool({ inputSchema: input, execute: () => read.promise }),
      edit_file: tool({
        inputSchema: input,
        needsApproval: true,
        execute: async () => {
          count++
          edited.resolve()
          return 'edited'
        },
      }),
    },
    {},
    parts => {
      if (parts.some(part => part.state === 'approval-requested')) {
        review.resolve()
      }
    },
  )
  const running = f.run()
  try {
    await review.promise
    expect(count).toBe(0)
    f.decide('edit_file', true)
    await edited.promise
  } finally {
    read.resolve('read')
  }
  expect(await running).toBe('settled')
  expect(count).toBe(1)
  expect(f.program().output).toBe('["read","edited"]')
})

test('a new sidecar instance interrupts a parked program without replaying completed work', async () => {
  let reads = 0
  let edits = 0
  const f = await fixture(
    "await tools.read_file({path:'input'}); return await tools.edit_file({path:'output'})",
    {
      read_file: tool({ inputSchema: input, execute: async () => ++reads }),
      edit_file: tool({
        inputSchema: input,
        needsApproval: true,
        execute: async () => ++edits,
      }),
    },
  )
  expect(await f.run()).toBe('approval')
  const original = server
  await original.close()
  server = await startProgramSidecar()
  process.env.SIDECAR_URL = server.url
  process.env.SIDECAR_SECRET = server.secret
  f.decide('edit_file', true)
  expect(await f.run()).toBe('settled')
  expect(f.program().errorText).toContain('sidecar loss')
  expect(f.program().errorText).toContain('output-available')
  expect(await f.run()).toBe('none')
  expect([reads, edits]).toEqual([1, 0])
})
