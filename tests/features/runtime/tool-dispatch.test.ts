import { hasPendingTaskParts } from '@cv/convex/lib/subagent'
import { createAskTool } from '@cv/convex/model/tool/ask'
import { toolDefinitions } from '@cv/convex/model/tool/definitions'
import { dispatchLanguageModel, restoreRejectedCalls } from '@cv/convex/model/tool/dispatchTransport'
import { createExecTools, execDefinitions } from '@cv/convex/model/tool/execDefinition'
import { providerToolName } from '@cv/convex/model/tool/manifest'
import { liveToolRuntime, type SessionTools } from '@cv/convex/model/tool/sessionTools'
import { shellApprovalPolicy } from '@cv/convex/model/tool/shellApproval'
import { createShellOutputTool, createShellTool } from '@cv/convex/model/tool/shellTools'
import { createSendMessageTool, createTaskTool } from '@cv/convex/model/tool/task'
import { directMcpExecutionName } from '@cv/core/mcp-tool-selection'
import * as ToolNames from '@cv/core/tool-names'
import { hasPendingQuestions } from '@cv/core/utils/ask'
import { convertToModelMessages, jsonSchema, readUIMessageStream, streamText, tool, type ToolSet, toUIMessageStream, type UIMessage } from 'ai'
import { MockLanguageModelV4 } from 'ai/test'
import { expect, mock, test } from 'bun:test'
import { convexToJson, type Value } from 'convex/values'
import { z } from 'zod'

async function runtimeFor(targets: ToolSet) {
  const current = {
    names: Object.keys(targets),
    definitions: await toolDefinitions(targets),
  }
  const runtime: SessionTools = {
    current,
    frozen: { ...current, contextId: 'context' },
    wireDefinitions: execDefinitions(current.definitions.map(definition => ({
      ...definition,
      name: providerToolName(definition.name),
    }))),
    tools: {
      ...targets,
      [ToolNames.DISPATCH_ERROR_TOOL]: tool({
        inputSchema: z.object({ error: z.string() }),
        execute: async ({ error }): Promise<unknown> => {
          throw new Error(error)
        },
      }),
    },
    rejectedCalls: new Map(),
    assertAccess: async () => {},
  }
  if (current.names.length) {
    Object.assign(
      runtime.tools,
      await createExecTools(() => liveToolRuntime(runtime)),
    )
  }
  return runtime
}

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 1, reasoning: 0 },
}

async function run(
  runtime: SessionTools,
  name: string,
  input: unknown,
  initial?: UIMessage,
) {
  const model = new MockLanguageModelV4({
    doStream: async () => ({
      stream: new ReadableStream({
        start(controller) {
          controller.enqueue({ type: 'stream-start', warnings: [] })
          if (!initial) {
            controller.enqueue({
              type: 'tool-input-start',
              id: 'call',
              toolName: name,
            })
            controller.enqueue({
              type: 'tool-input-delta',
              id: 'call',
              delta: JSON.stringify(input),
            })
            controller.enqueue({ type: 'tool-input-end', id: 'call' })
            controller.enqueue({
              type: 'tool-call',
              toolCallId: 'call',
              toolName: name,
              input: JSON.stringify(input),
            })
          }
          controller.enqueue({
            type: 'finish',
            finishReason: {
              unified: initial ? 'stop' : 'tool-calls',
              raw: undefined,
            },
            usage,
          })
          controller.close()
        },
      }),
    }),
  })
  const result = streamText({
    model: await dispatchLanguageModel(model, runtime),
    messages: initial
      ? await convertToModelMessages([initial], { tools: runtime.tools })
      : [{ role: 'user', content: 'Do the work' }],
    tools: runtime.tools,
    toolApproval: shellApprovalPolicy(runtime.tools),
    maxRetries: 0,
  })
  const snapshots: UIMessage[] = []
  for await (const message of readUIMessageStream({
    message: initial,
    stream: toUIMessageStream({
      stream: result.stream,
      tools: runtime.tools,
      onError: String,
    }),
    terminateOnError: true,
  })) {
    snapshots.push({
      ...message,
      parts: restoreRejectedCalls(message.parts, runtime),
    })
  }
  return {
    message: snapshots.at(-1)!,
    snapshots,
    request: model.doStreamCalls[0]!,
  }
}

test('direct questions and tasks remain pending for Corvori to handle', async () => {
  const runtime = await runtimeFor({
    ask: await createAskTool(),
    task: await createTaskTool('- Explore'),
  })
  const input = {
    questions: [
      { question: 'Choose', options: [{ label: 'A' }, { label: 'B' }] },
    ],
  }
  const asked = await run(runtime, 'ask', input)
  expect(hasPendingQuestions(asked.message.parts)).toBe(true)
  expect(asked.message.parts).toContainEqual(
    expect.objectContaining({
      type: 'tool-ask',
      input,
    }),
  )
  const delegated = await run(
    await runtimeFor({ task: await createTaskTool('- Explore') }),
    'task',
    { agent_name: 'Explore', title: 'Inspect code', prompt: 'Inspect code' },
  )
  expect(hasPendingTaskParts(delegated.message.parts)).toBe(true)
  const sent = await run(
    await runtimeFor({ send_message: await createSendMessageTool() }),
    'send_message',
    { task: 'Inspect code', message: 'Check the handler too' },
  )
  expect(hasPendingTaskParts(sent.message.parts)).toBe(true)
  expect(asked.request.tools?.map((entry) => entry.name)).toEqual([
    'ask',
    'task',
    'exec',
    'list',
    'info',
  ])
})

test('advertises and validates the renamed shell arguments for direct calls', async () => {
  const context = {
    sessionId: 'session' as never,
    ownerId: 'session' as never,
    workspaceId: 'workspace',
  }
  let executed = 0
  const shellTool = await createShellTool(context)
  const outputTool = await createShellOutputTool(context)
  const runtime = await runtimeFor({
    shell: tool({
      inputSchema: shellTool.inputSchema,
      execute: async () => ++executed,
    }),
    shell_output: tool({
      inputSchema: outputTool.inputSchema,
      execute: async () => ++executed,
    }),
  })

  const input = { cmd: 'pwd', wait: 0, desc: 'Print the working directory' }
  const direct = await run(runtime, 'shell', input)
  expect(direct.message.parts).toContainEqual(
    expect.objectContaining({
      type: 'tool-shell',
      state: 'output-available',
      input,
    }),
  )
  const definitions = direct.request.tools ?? []
  expect(definitions.map(entry => entry.name)).toEqual([
    'shell',
    'shell_output',
    'exec',
    'list',
    'info',
  ])
  const [shell, output] = definitions
  expect(shell).toMatchObject({
    inputSchema: { required: ['cmd'] },
  })
  if (shell?.type !== 'function' || output?.type !== 'function') {
    throw new Error('Expected shell function definitions')
  }
  expect(Object.keys(shell.inputSchema.properties ?? {}).sort()).toEqual([
    'cmd',
    'cwd',
    'desc',
    'sandbox',
    'wait',
  ])
  expect(Object.keys(output.inputSchema.properties ?? {}).sort()).toEqual([
    'jobId',
    'offset',
    'wait',
  ])

  const legacyInput = {
    cmd: 'pwd && ls -la',
    description: 'Show current directory and contents',
  }
  const legacy = await run(runtime, 'shell', legacyInput)
  expect(legacy.message.parts).toContainEqual(
    expect.objectContaining({
      type: 'tool-shell',
      state: 'output-available',
      input: { cmd: legacyInput.cmd, desc: legacyInput.description },
    }),
  )

  const read = await run(runtime, 'shell_output', { jobId: '1', wait: 0 })
  expect(read.message.parts).toContainEqual(
    expect.objectContaining({
      type: 'tool-shell_output',
      state: 'output-available',
    }),
  )
  const invalidShellInputs = [
    { command: 'pwd', wait_seconds: 0, description: 'Print the working directory' },
    { cmd: 'pwd', retry: { jobId: '1' } },
    { cmd: 'pwd', writeDirs: ['/tmp'] },
  ]
  for (const input of invalidShellInputs) {
    const invalid = await run(runtime, 'shell', input)
    expect(invalid.message.parts).toContainEqual(
      expect.objectContaining({ type: 'tool-shell', state: 'output-error' }),
    )
  }
  const oldRead = await run(runtime, 'shell_output', {
    jobId: '1',
    wait_seconds: 0,
  })
  expect(oldRead.message.parts).toContainEqual(
    expect.objectContaining({ type: 'tool-shell_output', state: 'output-error' }),
  )
  expect(executed).toBe(3)
})

test('exec is replayed under its own name and rejected when tools are disabled', async () => {
  const runtime = await runtimeFor({
    read_file: tool({ inputSchema: z.object({ path: z.string() }) }),
  })
  const input = { code: 'return 1', desc: 'Check the result' }
  const result = await run(runtime, 'exec', input)
  const script = result.message.parts.find(({ type }) => type === 'tool-exec')
  expect(script).toMatchObject({ state: 'input-available', input })
  expect(result.request.tools?.find(({ name }) => name === 'exec'))
    .toMatchObject({
      inputSchema: {
        properties: { desc: { type: 'string' } },
        required: ['code'],
      },
    })

  const aliased = await run(runtime, 'exec', {
    code: input.code,
    description: input.desc,
  })
  expect(aliased.message.parts.find(({ type }) => type === 'tool-exec'))
    .toMatchObject({ state: 'input-available', input })

  const completed = {
    ...result.message,
    parts: [{ ...script, state: 'output-available', output: '1' }],
  } as UIMessage
  const replay = await run(runtime, '', {}, completed)
  expect(replay.request.prompt).toContainEqual({
    role: 'assistant',
    content: [
      expect.objectContaining({
        type: 'tool-call',
        toolName: 'exec',
        input,
      }),
    ],
  })
  expect(replay.request.prompt).toContainEqual({
    role: 'tool',
    content: [
      expect.objectContaining({
        type: 'tool-result',
        toolName: 'exec',
        output: { type: 'text', value: '1' },
      }),
    ],
  })

  runtime.current.names = []
  const disabled = await run(runtime, 'exec', input)
  expect(disabled.message.parts).toContainEqual(
    expect.objectContaining({
      state: 'output-error',
      errorText: expect.stringContaining('No tools are enabled'),
    }),
  )
})

test('direct discovery reads live tools beyond the frozen provider list', async () => {
  const schema = {
    $schema: 'https://json-schema.org/draft/2020-12/schema',
    type: 'object' as const,
    properties: {
      path: { type: 'string' as const },
      text: { $ref: '#/$defs/text' },
    },
    required: ['path', 'text'],
    $defs: { text: { type: 'string' as const } },
  }
  const runtime = await runtimeFor({
    read_file: tool({ inputSchema: z.strictObject({ path: z.string() }) }),
  })
  const live = await runtimeFor({
    write_file: tool({
      description: 'Write a file\nPass its new contents.',
      inputSchema: jsonSchema(schema),
    }),
  })
  runtime.refreshLiveTools = async () => live

  const list = await run(runtime, 'list', {})
  expect(list.request.tools?.map(entry => entry.name))
    .toEqual(['read_file', 'exec', 'list', 'info'])
  expect(list.message.parts).toContainEqual(expect.objectContaining({
    type: 'tool-list',
    state: 'output-available',
    output: [{ name: 'write_file', description: 'Write a file' }],
  }))

  const info = await run(runtime, 'info', { name: 'write_file' })
  const result = info.message.parts.find(part => part.type === 'tool-info')
  if (!result || !('output' in result) || typeof result.output !== 'string') {
    throw new Error('Expected a JSON text result from info')
  }
  expect(result.state).toBe('output-available')
  expect(JSON.parse(result.output)).toEqual({
    name: 'write_file',
    description: 'Write a file\nPass its new contents.',
    inputSchema: schema,
  })
  expect(() => convexToJson(info.message.parts as Value)).not.toThrow()
  const replay = await run(runtime, '', {}, info.message)
  expect(replay.request.prompt).toContainEqual({
    role: 'tool',
    content: [expect.objectContaining({
      type: 'tool-result',
      toolName: 'info',
      output: { type: 'text', value: result.output },
    })],
  })

  const cases = [
    ['read_file', 'You cannot use this tool.'],
    ['unknown_tool', "This tool doesn't exist."],
  ] as const
  for (const [name, errorText] of cases) {
    const rejected = await run(runtime, 'info', { name })
    expect(rejected.message.parts).toContainEqual(expect.objectContaining({
      type: 'tool-info',
      state: 'output-error',
      errorText: expect.stringContaining(errorText),
    }))
  }

  runtime.refreshLiveTools = async () => runtimeFor({})
  const empty = await run(runtime, 'list', {})
  expect(empty.message.parts).toContainEqual(expect.objectContaining({
    type: 'tool-list',
    state: 'output-error',
    errorText: expect.stringContaining('No tools are enabled'),
  }))
})

test('native calls distinguish inaccessible tools and unknown names', async () => {
  const external = directMcpExecutionName(
    { id: 'docs', label: '' },
    { name: 'find_document' },
  )
  const runtime = await runtimeFor({
    ask: await createAskTool(),
    [external]: tool({ inputSchema: z.object({}) }),
  })
  runtime.current.names = ['ask']
  const cases = [
    ['read_file', 'You cannot use this tool.'],
    [external, 'You cannot use this tool.'],
    ['unknown_tool', "This tool doesn't exist."],
  ] as const
  for (const [name, errorText] of cases) {
    const rejected = await run(runtime, providerToolName(name), {})
    expect(rejected.message.parts).toContainEqual(expect.objectContaining({
      type: 'tool-' + name,
      state: 'output-error',
      errorText: expect.stringContaining(errorText),
    }))
  }
})

test('rejected native calls replay with the requested name and input', async () => {
  let executed = 0
  const runtime = await runtimeFor({
    work: tool({
      description: 'New contract',
      inputSchema: z.object({ value: z.string() }),
      execute: async () => {
        executed++
        return 'Done'
      },
    }),
  })
  runtime.frozen = {
    ...runtime.frozen,
    definitions: [{
      name: 'work',
      description: 'Old contract',
      inputSchema: '{"type":"object"}',
    }],
  }
  runtime.wireDefinitions = execDefinitions(runtime.frozen.definitions!)
  const input = { value: 'x' }
  const changed = await run(runtime, 'work', input)
  expect(changed.message.parts).toContainEqual(
    expect.objectContaining({
      type: 'tool-work',
      state: 'output-error',
      input,
    }),
  )

  runtime.rejectedCalls.clear()
  const replay = await run(runtime, '', {}, changed.message)
  expect(replay.request.prompt).toContainEqual({
    role: 'assistant',
    content: [
      expect.objectContaining({ type: 'tool-call', toolName: 'work', input }),
    ],
  })
  expect(replay.request.prompt).toContainEqual({
    role: 'tool',
    content: [
      expect.objectContaining({ type: 'tool-result', toolName: 'work' }),
    ],
  })

  const unavailable = [
    'unknown',
    'execute',
    'call_tool',
    'get_tool',
    ToolNames.DISPATCH_ERROR_TOOL,
  ]
  for (const name of unavailable) {
    const invalid = await run(runtime, name, input)
    expect(invalid.message.parts).toContainEqual(
      expect.objectContaining({ type: `tool-${name}`, state: 'output-error' }),
    )
  }
  expect(executed).toBe(0)
})

test('an MCP alias routes natively and replays without exposing its execution key', async () => {
  const name = externalFetchName()
  const runtime = await runtimeFor({
    [name]: tool({
      inputSchema: z.object({ url: z.string() }),
      execute: async ({ url }) => `External: ${url}`,
    }),
  })
  const input = { url: 'https://example.test' }
  const first = await run(runtime, 'web_fetch', input)
  expect(first.request.tools?.map(entry => entry.name))
    .toEqual(['web_fetch', 'exec', 'list', 'info'])
  expect(first.message.parts).toContainEqual(expect.objectContaining({
    type: `tool-${name}`,
    output: 'External: https://example.test',
  }))
  const replay = await run(runtime, '', {}, first.message)
  expect(replay.request.prompt).toContainEqual({
    role: 'assistant',
    content: [
      expect.objectContaining({ type: 'tool-call', toolName: 'web_fetch' }),
    ],
  })
  expect(replay.request.prompt).toContainEqual({
    role: 'tool',
    content: [
      expect.objectContaining({ type: 'tool-result', toolName: 'web_fetch' }),
    ],
  })
})

test('a same-schema implementation switch refuses the old native alias and exposes the new one through info', async () => {
  const name = externalFetchName()
  const execute = mock(async () => 'external')
  const schema = z.object({ url: z.string() })
  const builtin = await runtimeFor({ web_fetch: tool({ inputSchema: schema }) })
  const mcp = await runtimeFor({
    [name]: tool({ inputSchema: schema, execute }),
  })
  mcp.frozen = builtin.frozen
  mcp.wireDefinitions = builtin.wireDefinitions
  const stale = await run(mcp, 'web_fetch', { url: 'https://example.test' })
  expect(execute).not.toHaveBeenCalled()
  expect(stale.message.parts).toContainEqual(expect.objectContaining({
    type: 'tool-web_fetch',
    errorText: expect.stringContaining('Native tool is unavailable or changed'),
  }))
  const discovery = await run(mcp, 'info', { name: 'web_fetch' })
  expect(discovery.message.parts).toContainEqual(expect.objectContaining({
    type: 'tool-info',
    output: expect.stringContaining('"name":"web_fetch"'),
  }))
})

function externalFetchName() {
  const server = { id: 'server', label: '' }
  const meta = { name: 'fetch', nameOverride: 'web_fetch' }
  return directMcpExecutionName(server, meta)
}
