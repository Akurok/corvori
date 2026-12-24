import type { ShellHostReview } from '@cv/convex/lib/tool/shellHostApproval'
import { patchToolApproval } from '@cv/convex/model/chat/approvals'
import { operationPart } from '@cv/convex/model/mcp/operations/parts'
import { postSidecar } from '@cv/convex/model/sidecar'
import { consumeProviderStep } from '@cv/convex/model/stream/engineStep'
import { reserveDirectSleeps } from '@cv/convex/model/stream/sleep'
import { createAskTool } from '@cv/convex/model/tool/ask'
import { toolDefinitions } from '@cv/convex/model/tool/definitions'
import { createExecTools, execDefinitions } from '@cv/convex/model/tool/execDefinition'
import { createEditFileTool, createReadFileTool, createWriteFileTool } from '@cv/convex/model/tool/files'
import { providerToolName } from '@cv/convex/model/tool/manifest'
import { McpWatcherDetached } from '@cv/convex/model/tool/mcpOperation'
import type { SessionTools } from '@cv/convex/model/tool/sessionTools'
import { shellFields } from '@cv/convex/model/tool/shellFields'
import { createShellTool } from '@cv/convex/model/tool/shellTools'
import { createSleepTool } from '@cv/convex/model/tool/sleep'
import { createVisualizeTool } from '@cv/convex/model/tool/visualize'
import { createYieldTool } from '@cv/convex/model/tool/yieldTurn'
import { mergeScriptDecisions } from '@cv/convex/model/workspaceExec/approval'
import { resumeExecScript } from '@cv/convex/model/workspaceExec/engine'
import { execHistory, execHistoryTools } from '@cv/convex/model/workspaceExec/history'
import type { ScriptPart } from '@cv/convex/model/workspaceExec/parts'
import { directMcpExecutionName } from '@cv/core/mcp-tool-selection'
import { mcpResult } from '@cv/core/types/mcp-result'
import type { ScriptInput } from '@cv/core/workspace/exec'
import { convertToModelMessages, tool, type ToolSet, type UIMessage } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { afterAll, beforeAll, expect, mock, spyOn, test } from 'bun:test'
import { getFunctionName } from 'convex/server'
import { convexToJson, jsonToConvex, type Value } from 'convex/values'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { z } from 'zod'
import { startExecSidecar } from '~/tests/helpers/exec-sidecar'

type Setup = Parameters<typeof resumeExecScript>[2]
type Ctx = Parameters<typeof resumeExecScript>[0]
let server: Awaited<ReturnType<typeof startExecSidecar>>
const previousSecret = process.env.SIDECAR_SECRET
const previous = process.env.SIDECAR_URL
beforeAll(async () => {
  server = await startExecSidecar()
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
  scriptInput: string | ScriptInput,
  tools: ToolSet,
  overrides: Partial<Setup> = {},
  onSave?: (parts: ScriptPart[]) => void,
  siblings: { toolName: string; input: unknown }[] = [],
) {
  const id = crypto.randomUUID()
  const definitions = await toolDefinitions(tools)
  const wireDefinitions = execDefinitions(definitions.map(definition => ({
    ...definition,
    name: providerToolName(definition.name),
  })))
  const names = [...Object.keys(tools).map(providerToolName), 'exec', 'list', 'info']
  expect(wireDefinitions.map(entry => entry.name)).toEqual(names)
  const runtime: SessionTools = {
    tools: { ...tools },
    current: { names: Object.keys(tools), definitions },
    frozen: { names: Object.keys(tools), definitions },
    wireDefinitions,
    rejectedCalls: new Map(),
    assertAccess: async () => {},
  }
  Object.assign(runtime.tools, await createExecTools(async () => runtime))
  const snapshots: ScriptPart[][] = []
  let parts: ScriptPart[] = []
  const ctx = {
    runQuery: async (ref: Parameters<typeof getFunctionName>[0]) =>
      getFunctionName(ref) === 'streams:_execScriptDecisions'
        ? parts.filter(part =>
          part.state === 'approval-responded' || part.state === 'output-denied'
          || (part.scriptWaitingForInput && part.state === 'output-available')
        )
        : true,
    runMutation: async (
      ref: Parameters<typeof getFunctionName>[0],
      args: { parts?: ScriptPart[] },
    ) => {
      if (getFunctionName(ref) === 'streams:_patchMessage') {
        parts = jsonToConvex(
          convexToJson(
            reserveDirectSleeps(parts, mergeScriptDecisions(parts, args.parts!)) as Value,
          ),
        ) as ScriptPart[]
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
              toolName: 'exec',
              toolCallId: id,
              input: JSON.stringify(typeof scriptInput === 'string'
                ? { code: scriptInput }
                : scriptInput),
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
    clipWarnings: [],
    ...overrides,
  } as unknown as Setup
  const execution = { streamId: 'stream' as never, generation: 1 }
  const result = await consumeProviderStep(ctx, execution, setup, Date.now() + 30_000)
  expect(result.shouldContinue).toBe(true)
  return {
    id,
    snapshots,
    parts: () => parts,
    script: () => parts.find(part => part.type === 'tool-exec')!,
    runtime,
    decide(name: string, approved: boolean) {
      const part = parts.find(part =>
        part.type === 'tool-' + name && part.state === 'approval-requested'
      )!
      parts = patchToolApproval(parts, {
        toolCallId: part.toolCallId!,
        approved,
      }).parts as ScriptPart[]
    },
    async resumeApprovals() {
      const messages = await convertToModelMessages([
        {
          role: 'assistant',
          parts: execHistory(parts as UIMessage['parts']),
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
        part.scriptWaitingForInput && part.state === 'input-available'
          ? { ...part, state: 'output-available', output }
          : part
      )
    },
    run: () =>
      resumeExecScript(ctx, execution, {
        ...setup,
        output: { ...setup.output, parts },
      }, Date.now() + 30_000),
  }
}

test('visualize publishes the original fragment once for direct and exec calls', async () => {
  const visual = { title: 'Graph', html: '<svg></svg>' }
  const f = await fixture(
    'return await tools.visualize(' + JSON.stringify(visual) + ')',
    { visualize: await createVisualizeTool() }, {}, undefined,
    [{ toolName: 'visualize', input: visual }],
  )
  expect(await f.run()).toBe('settled')
  const parts = f.parts().filter(part => part.type === 'tool-visualize')
  expect(parts).toHaveLength(2)
  for (const part of parts) {
    expect(part).toMatchObject({
      input: visual, state: 'output-available', output: { published: true },
    })
  }
})

const input = z.object({ path: z.string() })
test('streams normal children, parks and resumes independent decisions, and replays only the script result', async () => {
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
    parts: execHistory(f.parts() as UIMessage['parts']),
  }
  const replay = await convertToModelMessages([message], {
    tools: execHistoryTools(),
  })
  expect(message.parts.filter(part => part.type.startsWith('tool-')))
    .toHaveLength(1)
  expect(JSON.stringify(replay.at(-1))).toContain('fulfilled')
  expect(JSON.stringify(replay.at(-1))).toContain('rejected')
})

test.each([false, true])('exec runs a fresh host command only after user approval (%s)',
  async approved => {
    const workspace = { workspaceId: 'workspace', label: 'Repo', path: '/fixture' }
    const reviews = new Map<string, ShellHostReview>()
    const launches: Record<string, unknown>[] = []
    const original = globalThis.fetch
    const fetch = spyOn(globalThis, 'fetch')
    fetch.mockImplementation(
      Object.assign(
        async (
          url: Parameters<typeof original>[0],
          init?: Parameters<typeof original>[1],
        ) => {
          const path = new URL(String(url)).pathname
          if (path === '/shell/info') {
            return Response.json({
              shell: '/bin/bash',
              selectedShell: '/bin/bash',
              sandbox: { platform: 'linux', availability: { status: 'available' } },
            })
          }
          if (path === '/shell/host/review') {
            return Response.json({
              cwd: '/fixture/.test-elec',
              shell: '/bin/bash',
              key: 'host-review',
            })
          }
          if (path === '/shell/start') {
            launches.push(JSON.parse(String(init?.body)))
            return Response.json({ jobId: 'host-job', mode: 'pipe' })
          }
          return original(url, init)
        },
        { preconnect: original.preconnect },
      ),
    )
    try {
      let reviewed = false
      const shell = await createShellTool({
        sessionId: 'session' as never,
        ownerId: 'session' as never,
        workspaceId: workspace.workspaceId,
        workspace,
        shellHostReviews: reviews,
        findShell: async () => null,
        pathPolicy: async call => ({
          manuallyApproved: reviewed,
          shellHostReview: call && reviews.get(call.id),
        }),
        claimHostShell: async () => reviewed,
      })
      const requested = {
        cmd: 'npm install electron',
        cwd: '.test-elec',
        desc: 'Download fixture',
        wait: 0,
        escalate: true,
      }
      const f = await fixture(
        'return await tools.shell(' + JSON.stringify(requested) + ')',
        { shell } as unknown as ToolSet,
        { workspace, workspaceSessionId: 'session' as never },
      )
      f.runtime.shellHostReviews = reviews
      expect(await f.run()).toBe('blocked')
      expect(f.parts().find(part => part.type === 'tool-shell')).toMatchObject({
        state: 'approval-requested',
        input: requested,
        approvalHostReview: { cwd: '/fixture/.test-elec' },
      })
      expect(launches).toEqual([])
      f.decide('shell', approved)
      reviewed = approved
      expect(await f.run()).toBe('settled')
      expect(launches).toEqual(approved
        ? [expect.objectContaining({
          command: requested.cmd,
          cwd: requested.cwd,
          hostReview: 'host-review',
        })]
        : [])
    } finally {
      fetch.mockRestore()
    }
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
    const f = await fixture('return await tools.write_file({path:"test"})', tools)
    expect(await f.run()).toBe('blocked')
    f.decide('write_file', true)
    if (lost) {
      const parent = f.parts().find(part => part.type === 'tool-exec')!
      await fetch(server.url + '/workspace/exec/cancel', {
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
    expect(f.parts().find(part => part.type === 'tool-exec')?.state).toBe(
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
  expect(f.parts().filter(part => part.scriptId).map(part => part.input))
    .toEqual(paths.map(path => ({ path })))
  expect(f.script().output).toBe(JSON.stringify(paths))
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
  expect(JSON.parse(String(safe.script().output))).toEqual(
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
    expect(invalid.script().state).toBe('output-error')
  }
  expect(dispatched).toBe(0)
})

test('replays nested images and notes without manufacturing an outer approval', async () => {
  const source = [
    {
      type: 'tool-exec',
      bootId: 'boot',
      toolCallId: 'p',
      state: 'output-available',
      input: { code: 'return {}' },
      output: '{"$key":42}',
    },
    {
      type: 'tool-read_file',
      toolCallId: 'c',
      scriptId: 'p',
      state: 'output-available',
      output: { kind: 'image', mediaType: 'image/png', base64: 'cGl4ZWxz' },
      approval: { id: 'a', approved: true, note: 'Inspect the chart' },
    },
  ] as unknown as UIMessage['parts']
  const message: UIMessage = {
    id: 'm',
    role: 'assistant',
    parts: execHistory(source),
  }
  const { collectApprovalNotes } = await import(
    '@cv/convex/model/stream/historyApprovals'
  )
  expect(collectApprovalNotes([message]).get('p')).toBe('Inspect the chart')
  const replay = await convertToModelMessages([message], {
    tools: execHistoryTools(),
  })
  const serialized = JSON.stringify(replay)
  expect(serialized).toContain('cGl4ZWxz')
  expect(serialized).toContain('$key')
  expect(serialized).not.toContain('tool-approval-request')
})

test('parallel workspace edits run without review and can be reverted together', async () => {
  const path = join(server.dir, 'project')
  await mkdir(path)
  const original = 'first line\nsecond line\n'
  await writeFile(join(path, 'note.txt'), original)
  const workspace = {
    workspaceId: 'project',
    path,
    label: 'Project',
    sources: [{ id: 'project', label: 'Project', path }],
  }
  const context = {
    sessionId: 'checkpoint-session' as never,
    ownerId: 'checkpoint-session' as never,
    workspaceId: 'project',
    workspace,
  }
  const capture = {
    groupId: 'parallel-edits',
    participantId: 'turn',
    root: true,
  }
  await postSidecar('/checkpoints/begin', {
    ...capture,
    workspace,
    sessionId: context.sessionId,
  })
  const f = await fixture({
    structured: false,
    code: `
      const { content } = JSON.parse(await tools.read_file({path:'note.txt'}))
      if (!content.includes('first line')) throw Error('Missing input')
      await Promise.all([
        tools.edit_file({path:'note.txt', edits:[{oldText:'first line', newText:'edited first'}]}),
        tools.edit_file({path:'note.txt', edits:[{oldText:'second line', newText:'edited second'}]}),
      ])
      return JSON.parse(await tools.read_file({path:'note.txt'})).content
    `,
  }, {
    read_file: await createReadFileTool(context),
    edit_file: await createEditFileTool(context),
    write_file: await createWriteFileTool(context),
  }, { workspace, workspaceSessionId: context.sessionId }, undefined, [
    { toolName: 'write_file', input: { path: 'created.txt', content: 'new' } },
  ])
  expect(await f.run()).toBe('settled')
  expect(f.snapshots.flat().some(part => part.state === 'approval-requested'))
    .toBe(false)
  expect(f.script().output).toBe(
    JSON.stringify('edited first\nedited second\n'),
  )
  expect(await readFile(join(path, 'created.txt'), 'utf8')).toBe('new')

  const checkpointId = 'parallel-edits'
  const result = await postSidecar<{ publication: { files: unknown[] } }>(
    '/checkpoints/finish',
    { ...capture, checkpointId },
  )
  expect(result.publication.files).toHaveLength(2)
  await postSidecar('/checkpoints/restore', {
    checkpointId,
    sessionId: context.sessionId,
    operationId: 'undo-parallel-edits',
    revision: 0,
    direction: 'revert',
    workspace,
    allowedPaths: [],
  })
  expect(await readFile(join(path, 'note.txt'), 'utf8')).toBe(original)
  expect(await Bun.file(join(path, 'created.txt')).exists()).toBe(false)
})

test('returns structured file replies by default', async () => {
  const path = join(server.dir, 'structured-project')
  await mkdir(path)
  const workspace = {
    workspaceId: 'structured-project',
    path,
    label: 'Project',
    sources: [{ id: 'structured-project', label: 'Project', path }],
  }
  const context = {
    sessionId: 'session' as never,
    ownerId: 'session' as never,
    workspaceId: workspace.workspaceId,
    workspace,
  }
  const f = await fixture(`
    const path = 'note.txt';
    const { bytes } = await tools.write_file({path, content:'first' + 'x'.repeat(8100)});
    const { edits } = await tools.edit_file({path, edits:[{oldText:'first', newText:'café'}]});
    const [{ content }, text] = await Promise.all([
      tools.read_file({path}), tools.web_fetch({}),
    ]);
    return { bytes, edits, length: content.length, prefix: content.slice(0, 4), text };
  `, {
    read_file: await createReadFileTool(context),
    write_file: await createWriteFileTool(context),
    edit_file: await createEditFileTool(context),
    web_fetch: tool({
      inputSchema: z.object({}),
      execute: async () => '{"kind":"plain text"}',
    }),
  }, { workspace, workspaceSessionId: context.sessionId })

  const suffix = 'x'.repeat(8100)
  expect(await f.run()).toBe('settled')
  expect(JSON.parse(String(f.script().output))).toEqual({
    bytes: 8105,
    edits: 1,
    length: 8104,
    prefix: 'café',
    text: '{"kind":"plain text"}',
  })
  expect(await readFile(join(path, 'note.txt'), 'utf8')).toBe('café' + suffix)
  expect(f.parts().find(part => part.type === 'tool-read_file')?.outputRef)
    .toBeDefined()
  for (const name of ['read_file', 'write_file', 'edit_file']) {
    expect(typeof f.parts().find(part => part.type === 'tool-' + name)?.output)
      .toBe('string')
  }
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
  expect(f.script().output).toBe('["read","edited"]')
})

test('a new sidecar instance interrupts a parked script without replaying completed work', async () => {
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
  server = await startExecSidecar()
  process.env.SIDECAR_URL = server.url
  process.env.SIDECAR_SECRET = server.secret
  f.decide('edit_file', true)
  expect(await f.run()).toBe('settled')
  expect(f.script().errorText).toContain('full result unavailable')
  expect(f.script().errorText).toContain('Completed tools may already have run')
  expect(f.script().errorText).toContain('output-available')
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
      tools.exec({code:'return 1'}), tools.info('disabled'), tools.info(null),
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
  expect(JSON.parse(String(f.script().output))).toEqual({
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
  expect(f.parts().filter(part => part.scriptId).map(part => part.type))
    .toEqual([
      'tool-web_fetch_js',
      'tool-web_fetch_js',
    ])
})

test('exec distinguishes inaccessible tools, unknown names, and a missing runtime', async () => {
  const code = `
    const calls = await Promise.allSettled([
      tools.read_file({ path: "session://" }), tools.unknown_tool({}),
    ])
    return calls.map(call => call.reason.message)
  `
  const otherTool = tool({ inputSchema: z.object({}), execute: async () => true })
  const f = await fixture(code, { other_tool: otherTool })
  expect(await f.run()).toBe('settled')
  const errors = [
    'You cannot use this tool.',
    "This tool doesn't exist.",
  ]
  expect(JSON.parse(String(f.script().output))).toEqual(errors)
  expect(f.parts().filter(part => part.scriptId).map(part => part.errorText))
    .toEqual(errors)

  const unavailable = await fixture(code, { other_tool: otherTool })
  unavailable.runtime.refreshLiveTools = async () => undefined
  expect(await unavailable.run()).toBe('settled')
  expect(JSON.parse(String(unavailable.script().output))).toEqual([
    'Tool unavailable, try again later.',
    'Tool unavailable, try again later.',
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
    scriptYieldQueued: true,
    state: 'input-available',
  })
  expect(f.parts().find(part => part.type === 'tool-ask')).toMatchObject({
    scriptWaitingForInput: true,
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
  expect(JSON.parse(String(f.script().output))).toEqual({
    queued: { queued: true },
    reply,
    count: 1,
    wait: { wakeAt },
  })
  expect(writes).toBe(1)
})

test('rejects duplicate yields and cancels the queued request if its script fails', async () => {
  const f = await fixture(`
    await tools.yield({ name: 'Ada' })
    const [duplicate] = await Promise.allSettled([tools.yield({ name: 'Bob' })])
    throw new Error('Second yield was ' + duplicate.status)
  `, { yield: await createYieldTool() })

  expect(await f.run()).toBe('settled')
  expect(f.script().errorText).toContain('Second yield was rejected')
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
  const nested = f.parts().find(part => part.scriptId && part.type === 'tool-sleep')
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
  expect(JSON.parse(String(f.script().output))).toEqual({
    wait: { wakeAt },
    count: 1,
  })
  expect(writes).toBe(1)
})

test('settles parallel direct calls and resumed approvals before processing queued scripts', async () => {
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
  const f = await fixture('return await tools.read_file({ path: "script-1" })', {
    read_file: worker,
  }, {}, undefined, [
    { toolName: 'read_file', input: { path: 'first' } },
    { toolName: 'read_file', input: { path: 'second' } },
    { toolName: 'read_file', input: { path: 'approved' } },
    {
      toolName: 'exec',
      input: { code: 'return await tools.read_file({ path: "script-2" })' },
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
    'script-1',
    'script-2',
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
  server = await startExecSidecar()
  process.env.SIDECAR_URL = server.url
  process.env.SIDECAR_SECRET = server.secret
  const answer = {
    answeredBy: 'Ada',
    answers: [{ questionIndex: 0, answer: 'Yes' }],
  }
  f.answer(answer)
  expect(await f.run()).toBe('settled')
  expect(writes).toBe(1)
  expect(f.script().errorText).toContain('full result unavailable')
  const replay = execHistory(f.parts() as UIMessage['parts'])
  const result = (replay.find(part => part.type === 'tool-exec') as ScriptPart)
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
  server = await startExecSidecar()
  process.env.SIDECAR_URL = server.url
  process.env.SIDECAR_SECRET = server.secret

  expect(await f.run()).toBe('settled')
  expect(f.script().errorText).toContain('full result unavailable')
  expect(f.script().errorText).toContain(
    JSON.stringify({ wakeAt }).slice(1, -1),
  )
  expect(writes).toBe(1)
})

test('exposes native MCP JSON to scripts and keeps media in provider history', async () => {
  const structuredContent = { findings: [{ count: 42 }] }
  const full = mcpResult({
    structuredContent,
    content: [
      { type: 'text', text: JSON.stringify(structuredContent) },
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
  const definition = { definition: { inputSchema: { type: 'object' } } }
  const tools = {
    sketch_diagram: tool({ inputSchema: input, execute: async () => full }),
    search_mcp_tools: tool({
      inputSchema: z.object({ tool: z.string() }),
      execute: async () => JSON.stringify(definition),
    }),
  }
  const code = `
    const result = await tools.sketch_diagram({ path: 'example' });
    const page = await tools.search_mcp_tools({ tool: 'diagram' });
    return { result, page };
  `
  const f = await fixture(code, tools)
  expect(await f.run()).toBe('settled')
  const output = String(f.script().output)
  expect(JSON.parse(output)).toMatchObject({
    page: definition,
    result: { structuredContent },
  })
  expect(output).toContain('output-ref')
  expect(output).not.toContain('private-id')
  expect(output).not.toContain('Client only')
  expect(output).not.toContain('cGl4ZWxz')

  const replay = execHistory(f.parts() as UIMessage['parts'])
  const prompt = await convertToModelMessages([{
    role: 'assistant',
    parts: replay,
  }], {
    tools: execHistoryTools(),
  })
  expect(JSON.stringify(prompt)).toContain('cGl4ZWxz')

  const raw = await fixture({ code, structured: false }, tools)
  expect(await raw.run()).toBe('settled')
  const rawOutput = JSON.parse(String(raw.script().output))
  expect(rawOutput.page).toBe(JSON.stringify(definition))
  expect(rawOutput.result.structuredContent).toBeUndefined()
  expect(rawOutput.result.value).toContainEqual({
    type: 'text',
    text: JSON.stringify(structuredContent),
  })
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
  const output = mcpResult({ content: [{ type: 'text', text: 'Recovered diagram' }] }, {
    serverId: 'private-id',
    name: 'diagram',
  })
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
  expect(f.script().output).toContain('Recovered diagram')
})

test('exec binds a colliding alias to the pending MCP approval', async () => {
  const meta = { name: 'external_shell', nameOverride: 'shell' }
  const server = { id: 'mcp', label: '' }
  const name = directMcpExecutionName(server, meta)
  const executeExternal = mock(async () => 'external shell')
  const executeReplacement = mock(async () => 'replacement')
  const schema = z.object({})
  const external = tool({
    inputSchema: schema,
    needsApproval: true,
    execute: executeExternal,
  })

  for (const replace of [false, true]) {
    const f = await fixture('return await tools.shell({})', { [name]: external })
    expect(await f.run()).toBe('blocked')
    expect(f.parts()).toContainEqual(expect.objectContaining({
      type: `tool-${name}`,
      state: 'approval-requested',
    }))
    f.decide(name, true)
    if (replace) {
      f.runtime.current.names = ['shell']
      f.runtime.tools.shell = tool({ inputSchema: schema, execute: executeReplacement })
    }
    expect(await f.run()).toBe('settled')
    if (replace) {
      expect(f.script().errorText).toContain('This tool changed before it could run.')
    } else {
      expect(f.script().output).toBe('"external shell"')
    }
  }
  expect(executeExternal).toHaveBeenCalledTimes(1)
  expect(executeReplacement).not.toHaveBeenCalled()
})
