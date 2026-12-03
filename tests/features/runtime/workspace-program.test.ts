import { patchToolApproval } from '@cv/convex/model/chat/approvals'
import { operationPart } from '@cv/convex/model/mcp/operations/parts'
import { consumeProviderStep } from '@cv/convex/model/stream/engineStep'
import { reserveDirectSleeps } from '@cv/convex/model/stream/sleep'
import { createAskTool } from '@cv/convex/model/tool/ask'
import { toolDefinitions } from '@cv/convex/model/tool/definitions'
import { createEditFileTool, createReadFileTool } from '@cv/convex/model/tool/files'
import { McpWatcherDetached } from '@cv/convex/model/tool/mcpOperation'
import { createProgramTools, programDefinitions } from '@cv/convex/model/tool/programDefinition'
import type { SessionTools } from '@cv/convex/model/tool/sessionTools'
import { shellFields } from '@cv/convex/model/tool/shellFields'
import { createSleepTool } from '@cv/convex/model/tool/sleep'
import { createYieldTool } from '@cv/convex/model/tool/yieldTurn'
import { mergeProgramDecisions } from '@cv/convex/model/workspaceProgram/approval'
import { resumeWorkspaceProgram } from '@cv/convex/model/workspaceProgram/engine'
import { programHistory, programHistoryTools } from '@cv/convex/model/workspaceProgram/history'
import type { CellPart } from '@cv/convex/model/workspaceProgram/parts'
import { mcpResult } from '@cv/core/types/mcp-result'
import { convertToModelMessages, tool, type ToolSet, type UIMessage } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { afterAll, beforeAll, expect, spyOn, test } from 'bun:test'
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
  siblings: { toolName: string; input: unknown }[] = [],
) {
  const id = crypto.randomUUID()
  const definitions = await toolDefinitions(tools)
  const wireDefinitions = programDefinitions(definitions)
  const names = [...Object.keys(tools), 'execute', 'list', 'info']
  expect(wireDefinitions.map(entry => entry.name)).toEqual(names)
  const runtime: SessionTools = {
    tools: { ...tools },
    current: { names: Object.keys(tools), definitions },
    frozen: { names: Object.keys(tools), definitions },
    wireDefinitions,
    rejectedCalls: new Map(),
    assertAccess: async () => {},
  }
  Object.assign(runtime.tools, await createProgramTools(async () => runtime))
  const snapshots: CellPart[][] = []
  let parts: CellPart[] = []
  const ctx = {
    runQuery: async (ref: Parameters<typeof getFunctionName>[0]) =>
      getFunctionName(ref) === 'streams:_programDecisions'
        ? parts.filter(part =>
          part.state === 'approval-responded' || part.state === 'output-denied'
          || (part.programWaitingForInput && part.state === 'output-available')
        )
        : true,
    runMutation: async (
      ref: Parameters<typeof getFunctionName>[0],
      args: { parts?: CellPart[] },
    ) => {
      if (getFunctionName(ref) === 'streams:_patchMessage') {
        parts = jsonToConvex(
          convexToJson(reserveDirectSleeps(parts,
            mergeProgramDecisions(parts, args.parts!)) as Value),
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
      expect(tools?.map(entry => entry.name)).toEqual(names)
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
            siblings.forEach(({ toolName, input }, index) => {
              c.enqueue({
                type: 'tool-call',
                toolName,
                toolCallId: 'sibling-' + index,
                input: JSON.stringify(input),
              })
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
    async resumeApprovals() {
      const messages = await convertToModelMessages([
        {
          role: 'assistant',
          parts: programHistory(parts as UIMessage['parts']),
        },
      ], { tools: runtime.tools })
      return consumeProviderStep(ctx, execution, {
        ...setup,
        messages,
        output: { ...setup.output, parts },
      }, Date.now() + 30_000, true)
    },
    providerRequests: () => model.doStreamCalls.length,
    projectOperation(
      name: string,
      operation: Parameters<typeof operationPart>[0],
    ) {
      parts = parts.map(part =>
        part.type === 'tool-' + name
          ? operationPart(operation, part)
          : part
      )
    },
    answer(output: unknown) {
      parts = parts.map(part =>
        part.programWaitingForInput && part.state === 'input-available'
          ? { ...part, state: 'output-available', output }
          : part
      )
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
      inputSchema: z.strictObject(shellFields),
      needsApproval: true,
      execute: async function*() {
        yield { text: 'progress' }
        yield { text: 'done' }
      },
    }),
  }
  const f = await fixture(`
    const [a, b] = await Promise.all(['one','two'].map(path => tools.read_file({path})))
    const decisions = await Promise.allSettled([tools.edit_file({path:a}), tools.shell({cmd:'pwd',wait:0,desc:b})])
    return [a, b, decisions.map(x => x.status)]
  `, tools)
  expect(await f.run()).toBe('blocked')
  expect(f.parts().filter(part => part.state === 'approval-requested'))
    .toHaveLength(2)
  f.decide('shell', true)
  expect(await f.run()).toBe('blocked')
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
    expect(await f.run()).toBe('blocked')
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
    [...Array(4).fill('undefined'), 'function'],
  )
  for (const code of [
    'tools.read_file({path:"orphan"})',
    'return await tools.shell({cmd:"disabled"})',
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
  expect(await f.run()).toBe('blocked')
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
  expect(await f.run()).toBe('blocked')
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

test('discovers and invokes an enabled non-workspace tool and enforces the host manifest', async () => {
  const f = await fixture(`
    const list = await tools.list()
    const definition = await tools.info(list[0].name)
    const result = await tools.web_fetch_js({ path: 'example' })
    const dynamicResult = await tools[definition.name]({ path: 'variable' })
    const blocked = await Promise.allSettled([
      tools.execute({code:'return 1'}), tools.info('disabled'), tools.info(null),
    ])
    return { list, definition, result, dynamicResult, blocked: blocked.map(entry => entry.status) }
  `, {
    web_fetch_js: tool({
      description: 'Fetch an example',
      inputSchema: input,
      execute: async ({ path }) => path.toUpperCase(),
    }),
  })

  expect(await f.run()).toBe('settled')
  expect(JSON.parse(String(f.program().output))).toEqual({
    list: [{ name: 'web_fetch_js', description: 'Fetch an example' }],
    definition: {
      name: 'web_fetch_js',
      description: 'Fetch an example',
      inputSchema: expect.objectContaining({ type: 'object' }),
    },
    result: 'EXAMPLE',
    dynamicResult: 'VARIABLE',
    blocked: ['rejected', 'rejected', 'rejected'],
  })
  expect(f.parts().filter(part => part.programId).map(part => part.type))
    .toEqual([
      'tool-web_fetch_js',
      'tool-web_fetch_js',
    ])
})

test('queues yield while a timer, question, and approval settle independently', async () => {
  let writes = 0
  const f = await fixture(`
    const [queued, reply, count, wait] = await Promise.all([
      tools.yield({ name: 'Ada' }),
      tools.ask({ questions: [{ question: 'Where next?', options: [{label:'A'},{label:'B'}] }] }),
      tools.write_file({ path: 'draft' }),
      tools.sleep({ seconds: 300 }),
    ])
    return { queued, reply, count, wait }
  `, {
    ask: await createAskTool(),
    sleep: await createSleepTool(),
    yield: await createYieldTool(),
    write_file: tool({
      inputSchema: input,
      needsApproval: true,
      execute: async () => ++writes,
    }),
  })

  expect(await f.run()).toBe('blocked')
  expect(f.parts().find(part => part.type === 'tool-yield')).toMatchObject({
    programYieldQueued: true,
    state: 'input-available',
  })
  expect(f.parts().find(part => part.type === 'tool-ask')).toMatchObject({
    programWaitingForInput: true,
    state: 'input-available',
  })
  f.decide('write_file', true)
  expect(await f.run()).toBe('blocked')
  expect(writes).toBe(1)
  const reply = {
    answeredBy: 'Ada',
    answers: [{ questionIndex: 0, answer: 'B' }],
  }
  const wakeAt = f.parts().find(part => part.type === 'tool-sleep')!.sleepUntil!
  const clock = spyOn(Date, 'now').mockReturnValue(wakeAt)
  try {
    expect(await f.run()).toBe('blocked')
  } finally {
    clock.mockRestore()
  }
  expect(f.parts().find(part => part.type === 'tool-sleep'))
    .toMatchObject({ state: 'output-available', output: { wakeAt } })
  f.answer(reply)
  expect(await f.run()).toBe('settled')
  expect(JSON.parse(String(f.program().output))).toEqual({
    queued: { queued: true },
    reply,
    count: 1,
    wait: { wakeAt },
  })
  expect(writes).toBe(1)
})

test('rejects duplicate yields and cancels the queued request if its program fails', async () => {
  const f = await fixture(`
    await tools.yield({ name: 'Ada' })
    const [duplicate] = await Promise.allSettled([tools.yield({ name: 'Bob' })])
    throw new Error('Second yield was ' + duplicate.status)
  `, { yield: await createYieldTool() })

  expect(await f.run()).toBe('settled')
  expect(f.program().errorText).toContain('Second yield was rejected')
  const yields = f.parts().filter(part => part.type === 'tool-yield')
  expect(yields).toHaveLength(2)
  expect(yields.every(part => part.state === 'output-error')).toBe(true)
})

test('direct and nested timers coexist while independent work runs once', async () => {
  let writes = 0
  let approved = 0
  const f = await fixture(`
    const [wait, count] = await Promise.all([
      tools.sleep({ seconds: 300 }),
      tools.write_file({ path: 'draft' }),
    ])
    return { wait, count }
  `, {
    sleep: await createSleepTool(),
    read_file: tool({
      inputSchema: input,
      needsApproval: true,
      execute: async () => ++approved,
    }),
    write_file: tool({ inputSchema: input, execute: async () => ++writes }),
  }, {}, undefined, [
    { toolName: 'sleep', input: { seconds: 90 } },
    { toolName: 'sleep', input: { seconds: 301 } },
    { toolName: 'read_file', input: { path: 'review' } },
  ])
  const direct = f.parts().find(part => part.toolCallId === 'sibling-0')
  expect(direct?.state).toBe('input-available')
  const directDeadline = direct!.sleepUntil!
  expect(Number.isFinite(directDeadline)).toBe(true)
  expect(f.parts().find(part => part.toolCallId === 'sibling-1'))
    .toMatchObject({ state: 'output-error' })
  expect(approved).toBe(0)
  f.decide('read_file', true)
  expect(await f.resumeApprovals()).toMatchObject({ awaitingSleep: true })
  expect(approved).toBe(1)
  expect(f.providerRequests()).toBe(1)
  expect(await f.run()).toBe('blocked')
  expect(writes).toBe(1)
  const nested = f.parts().find(part => part.programId && part.type === 'tool-sleep')
  expect(nested?.state).toBe('input-available')
  const wakeAt = nested!.sleepUntil!
  expect(wakeAt).toBeGreaterThan(directDeadline)
  expect(f.parts().find(part => part.toolCallId === 'sibling-0')?.sleepUntil)
    .toBe(directDeadline)
  const clock = spyOn(Date, 'now').mockReturnValue(wakeAt)
  try {
    expect(await f.run()).toBe('settled')
  } finally {
    clock.mockRestore()
  }
  expect(JSON.parse(String(f.program().output))).toEqual({
    wait: { wakeAt },
    count: 1,
  })
  expect(writes).toBe(1)
})

test('settles parallel direct calls and resumed approvals before processing queued programs', async () => {
  const events: string[] = []
  let unblock!: () => void
  const bothStarted = new Promise<void>(resolve => {
    unblock = resolve
  })
  const worker = tool({
    inputSchema: input,
    needsApproval: ({ path }) => path === 'approved',
    execute: async ({ path }) => {
      events.push(path)
      if (path === 'second') unblock()
      if (path === 'first') await bothStarted
      return path
    },
  })
  const f = await fixture('return await tools.read_file({ path: "program-1" })',
    { read_file: worker }, {}, undefined, [
    { toolName: 'read_file', input: { path: 'first' } },
    { toolName: 'read_file', input: { path: 'second' } },
    { toolName: 'read_file', input: { path: 'approved' } },
    {
      toolName: 'execute',
      input: { code: 'return await tools.read_file({ path: "program-2" })' },
    },
  ])

  expect(events).toEqual(['first', 'second'])
  f.decide('read_file', true)
  expect((await f.resumeApprovals()).shouldContinue).toBe(true)
  expect(f.providerRequests()).toBe(1)
  expect(events).toEqual(['first', 'second', 'approved'])
  expect(await f.run()).toBe('settled')
  expect(await f.run()).toBe('settled')
  expect(events).toEqual([
    'first',
    'second',
    'approved',
    'program-1',
    'program-2',
  ])
})

test('keeps the answer and completed writes when a parked ask loses its worker', async () => {
  let writes = 0
  const f = await fixture(`
    await tools.write_file({ path: 'before' })
    const answer = await tools.ask({ questions: [{ question: 'Continue?', options: [{label:'Yes'},{label:'No'}] }] })
    await tools.write_file({ path: 'after' })
    return answer
  `, {
    ask: await createAskTool(),
    write_file: tool({ inputSchema: input, execute: async () => ++writes }),
  })
  expect(await f.run()).toBe('blocked')
  const original = server
  await original.close()
  server = await startProgramSidecar()
  process.env.SIDECAR_URL = server.url
  process.env.SIDECAR_SECRET = server.secret
  const answer = {
    answeredBy: 'Ada',
    answers: [{ questionIndex: 0, answer: 'Yes' }],
  }
  f.answer(answer)
  expect(await f.run()).toBe('settled')
  expect(writes).toBe(1)
  expect(f.program().errorText).toContain('sidecar loss')
  const replay = programHistory(f.parts() as UIMessage['parts'])
  const result = (replay.find(part => part.type === 'tool-execute') as CellPart)
    .output as { text: string }
  expect(JSON.parse(result.text).recoveredAnswers).toContainEqual(
    expect.objectContaining({ answer }),
  )
})

test('reports the timer deadline when worker loss interrupts a sleep', async () => {
  let writes = 0
  const f = await fixture(`
    await tools.write_file({ path: 'before' })
    await tools.sleep({ seconds: 300 })
    await tools.write_file({ path: 'after' })
  `, {
    sleep: await createSleepTool(),
    write_file: tool({ inputSchema: input, execute: async () => ++writes }),
  })
  expect(await f.run()).toBe('blocked')
  const wakeAt = f.parts().find(part => part.type === 'tool-sleep')!.sleepUntil
  expect(wakeAt).toEqual(expect.any(Number))
  await server.close()
  server = await startProgramSidecar()
  process.env.SIDECAR_URL = server.url
  process.env.SIDECAR_SECRET = server.secret

  expect(await f.run()).toBe('settled')
  expect(f.program().errorText).toContain('sidecar loss')
  expect(f.program().errorText).toContain(JSON.stringify({ wakeAt }).slice(1, -1))
  expect(writes).toBe(1)
})

test('keeps MCP media in the provider result and exposes a readable reference to the program', async () => {
  const full = mcpResult({
    content: [
      { type: 'text', text: 'Diagram' },
      { type: 'image', data: 'cGl4ZWxz', mimeType: 'image/png' },
      {
        type: 'text',
        text: 'Client only',
        annotations: { audience: ['user'] },
      },
    ],
  }, {
    serverId: 'private-id',
    name: 'diagram',
    display: { server: 'Sketch', name: 'diagram', output: 'output-ref' },
  })
  const f = await fixture(
    'return await tools.sketch_diagram({ path: "example" })',
    {
      sketch_diagram: tool({ inputSchema: input, execute: async () => full }),
    },
  )
  expect(await f.run()).toBe('settled')
  const output = String(f.program().output)
  expect(output).toContain('output-ref')
  expect(output).not.toContain('private-id')
  expect(output).not.toContain('Client only')
  expect(output).not.toContain('cGl4ZWxz')

  const replay = programHistory(f.parts() as UIMessage['parts'])
  const prompt = await convertToModelMessages([{
    role: 'assistant',
    parts: replay,
  }], {
    tools: programHistoryTools(),
  })
  expect(JSON.stringify(prompt)).toContain('cGl4ZWxz')
})

test('resumes nested MCP calls from their durable result without redispatch', async () => {
  let invocations = 0
  const args = { path: 'example' }
  const f = await fixture(
    'return await tools.sketch_diagram({ path: "example" })',
    {
      sketch_diagram: tool({
        inputSchema: input,
        execute: async (): Promise<unknown> => {
          invocations++
          throw new McpWatcherDetached()
        },
      }),
    },
  )
  expect(await f.run()).toBe('handoff')
  const call = f.parts().find(part => part.type === 'tool-sketch_diagram')!
  const output = mcpResult({
    content: [{ type: 'text', text: 'Recovered diagram' }],
  }, { serverId: 'private-id', name: 'diagram' })
  f.projectOperation('sketch_diagram', {
    _id: 'operation',
    name: 'sketch_diagram',
    toolCallId: call.toolCallId,
    args: JSON.stringify(args),
    state: 'completed',
    output: JSON.stringify(output),
  } as Parameters<typeof operationPart>[0])

  expect(await f.run()).toBe('settled')
  expect(invocations).toBe(1)
  expect(f.program().output).toContain('Recovered diagram')
})
