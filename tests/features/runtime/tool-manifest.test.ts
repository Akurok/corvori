/// <reference types="bun-types" />
import { getEnabledTools } from '@cv/convex/model/tool/build'
import { providerToolName, resolveToolManifest } from '@cv/convex/model/tool/manifest'
import { directMcpExecutionName, mcpToolSelectionKey } from '@cv/core/mcp-tool-selection'
import { describe, expect, test } from 'bun:test'

const session = {
  _id: 'session_1',
  workspace: { workspaceId: 'ws_1' },
  toolApprovals: undefined,
} as never

const mcpServer = {
  id: 'srv_1',
  label: 'Docs',
  url: 'https://mcp.example.com',
  transport: 'http',
  enabled: true,
  tools: [
    {
      name: 'search',
      description: 'Search the docs',
      inputSchema: '{"type":"object"}',
    },
  ],
}

const docsSelection = mcpToolSelectionKey(mcpServer, mcpServer.tools[0]!)
const docsExecution = directMcpExecutionName(mcpServer, mcpServer.tools[0]!)

const manifestFor = (over: Record<string, unknown> = {}) => {
  const { settings = null, mcpServers = [], ...rest } = over
  return resolveToolManifest({
    agent: { tools: ['web_fetch', 'web_search', docsSelection] } as never,
    invoker: { role: 'admin' } as never,
    session,
    resources: { settings, mcpServers },
    spawnableAgents: [],
    ...rest,
  } as never)
}

describe('tool manifest', () => {
  test('web_search needs a configured instance', () => {
    expect(manifestFor().names).not.toContain('web_search')

    const configured = manifestFor({
      settings: {
        webSearchInstances: [
          { engine: 'searxng', url: 'https://search.example.com' },
        ],
      },
    })
    expect(configured.names).toContain('web_search')
  })

  test('external MCP tools are captured with their wire metadata', () => {
    const manifest = manifestFor({ mcpServers: [mcpServer] })

    expect(manifest.names).toContain(docsExecution)
    expect(manifest.names.map(providerToolName)).toContain('docs_search')
    expect(manifest.mcp).toEqual([
      {
        name: docsExecution,
        serverId: 'srv_1',
        toolName: 'search',
        description: 'Search the docs',
        inputSchema: '{"type":"object"}',
      },
    ])
  })

  test('a provider alias alone does not select a direct MCP tool', () => {
    const manifest = manifestFor({
      agent: { tools: ['docs_search'] },
      mcpServers: [mcpServer],
    })

    expect(manifest.names).toEqual([])
    expect(manifest.mcp).toBeUndefined()
  })

  test('an MCP alias changes the provider name but keeps the wire name', () => {
    const aliased = {
      ...mcpServer,
      tools: [
        {
          name: 'search',
          nameOverride: 'find',
          description: 'Search the docs',
        },
      ],
    }
    const manifest = resolveToolManifest({
      agent: { tools: [mcpToolSelectionKey(aliased, aliased.tools[0]!)] } as never,
      invoker: { role: 'admin' } as never,
      session,
      resources: { settings: null, mcpServers: [aliased] },
      spawnableAgents: [],
    } as never)

    expect(manifest.names.map(providerToolName)).toContain('docs_find')
    expect(manifest.mcp?.[0]).toMatchObject({
      name: directMcpExecutionName(aliased, aliased.tools[0]!),
      toolName: 'search',
    })
  })

  test('a disabled server drops out of the manifest', () => {
    const manifest = manifestFor({
      mcpServers: [{ ...mcpServer, enabled: false }],
    })

    expect(manifest.names).not.toContain(docsExecution)
    expect(manifest.mcp).toBeUndefined()
  })

  test('an external tool cannot shadow a built-in', () => {
    const shadowing = {
      ...mcpServer,
      label: '',
      tools: [{ name: 'read_file' }],
    }
    const manifest = resolveToolManifest({
      agent: {
        tools: ['read_file', mcpToolSelectionKey(shadowing, shadowing.tools[0]!)],
      } as never,
      invoker: { role: 'admin' } as never,
      session,
      resources: { settings: null, mcpServers: [shadowing] },
      spawnableAgents: [],
    } as never)

    expect(manifest.names).toEqual(['read_file'])
    expect(manifest.mcp).toBeUndefined()
  })

  test('workspace tools require an admin but work without a project', () => {
    const tools = ['read_file', 'write_file', 'shell']

    expect(
      resolveToolManifest({
        agent: { tools } as never,
        invoker: { role: 'user' } as never,
        session,
        resources: { settings: null, mcpServers: [] },
        spawnableAgents: [],
      } as never).names,
    ).toEqual([])

    expect(
      resolveToolManifest({
        agent: { tools } as never,
        invoker: { role: 'admin' } as never,
        session: { _id: 'session_1' } as never,
        resources: { settings: null, mcpServers: [] },
        spawnableAgents: [],
      } as never).names,
    ).toEqual(['read_file', 'shell', 'shell_output', 'kill_shell'])
  })

  test('the shell is resolved agent-over-user, and only for the shell tool', () => {
    const shellFor = (over: Record<string, unknown>) =>
      resolveToolManifest({
        invoker: { role: 'admin' } as never,
        session,
        resources: { settings: null, mcpServers: [] },
        spawnableAgents: [],
        ...over,
        agent: { tools: ['shell'], ...(over.agent ?? {}) } as never,
      } as never).shell

    expect(shellFor({ defaultShell: '/bin/bash' })).toBe('/bin/bash')
    expect(shellFor({ settings: { shell: 'zsh' }, defaultShell: '/bin/bash' })).toBe('zsh') // prettier-ignore
    expect(
      shellFor({
        agent: { shell: 'pwsh' },
        settings: { shell: 'zsh' },
        defaultShell: '/bin/bash',
      }),
    ).toBe('pwsh')

    // Empty means "not set" in both forms, so it must not win over the default
    expect(shellFor({ settings: { shell: '' }, defaultShell: '/bin/bash' })).toBe('/bin/bash') // prettier-ignore

    // Nothing to describe when the agent cannot run commands at all
    expect(
      resolveToolManifest({
        agent: { tools: ['web_fetch'], shell: 'pwsh' } as never,
        invoker: { role: 'admin' } as never,
        session,
        resources: { settings: null, mcpServers: [] },
        spawnableAgents: [],
      } as never).shell,
    ).toBeUndefined()
  })

  test('the built shell tool names and runs the frozen shell', async () => {
    const manifest = resolveToolManifest({
      agent: { tools: ['shell'] } as never,
      invoker: { role: 'admin' } as never,
      session,
      resources: { settings: null, mcpServers: [] },
      spawnableAgents: [],
      defaultShell: 'C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe', // prettier-ignore
    } as never)

    const tools = await getEnabledTools(manifest, session, null)

    expect(tools.shell.description).toContain('with PowerShell')
  })

  test('a frozen manifest still builds when its MCP server is gone', async () => {
    const manifest = manifestFor({ mcpServers: [mcpServer] })

    // Settings no longer list the server; the tool stays on the wire
    const tools = await getEnabledTools(manifest, session, null, {
      ctx: { runQuery: async () => null } as never,
    })

    expect(tools[docsExecution]).toBeDefined()
    expect(
      tools[docsExecution].execute?.({ query: 'x' }, {} as never),
    ).rejects.toThrow('no longer configured')
  })
})

test('toolkit tools stay behind the broker when an unrelated direct alias has the same name', () => {
  const manifest = resolveToolManifest({
    agent: { tools: [docsSelection] },
    invoker: { role: 'admin' },
    session: {},
    resources: {
      settings: null,
      mcpServers: [{ ...mcpServer, toolkitId: 'linked', brokerEnabled: true }],
    },
    spawnableAgents: [],
  } as never)
  expect(manifest.mcp).toBeUndefined()
  expect(manifest.names).toEqual([])
})

test('frozen MCP contracts retain immutable references and reauthorize their materialization', async () => {
  const { compactDefinitions, frozenDefinitions } =
    await import('@cv/convex/model/tool/definitions')
  const { sameDefinition } = await import('@cv/convex/model/tool/manifest')
  const oldSchema = JSON.stringify({
    type: 'object',
    properties: { value: { type: 'string', description: 'x'.repeat(10_000) } },
  })
  const definition = {
    name: 'docs_work',
    inputSchema: oldSchema,
    description: 'Original instructions',
  }
  const manifest = {
    contextId: 'context',
    names: ['docs_work'],
    mcp: [
      {
        name: 'docs_work',
        serverId: 'server',
        toolName: 'work',
        definitionRef: 'old',
      },
    ],
  }
  const frozen = {
    ...manifest,
    definitions: compactDefinitions(manifest, [definition]),
  }
  expect(JSON.stringify(frozen).length).toBeLessThan(1000)
  let authorized = true
  const ctx = {
    runQuery: async () => {
      if (!authorized) throw new Error('Access revoked')
    },
    storage: {
      get: async () =>
        new Blob([
          JSON.stringify({
            name: 'work',
            inputSchema: oldSchema,
            description: 'Original instructions',
            metadata: '{}',
          }),
        ]),
    },
  } as never
  expect(
    await frozenDefinitions(ctx, frozen, {
      streamId: 'stream' as never,
      generation: 1,
    }),
  ).toEqual([{
    ...definition,
    description: expect.stringContaining(
      'Original instructions\nLocal MCP accepts',
    ),
  }])
  const updated = compactDefinitions(
    { ...manifest, mcp: [{ ...manifest.mcp[0]!, definitionRef: 'new' }] },
    [definition],
  )
  expect(sameDefinition(frozen.definitions[0], updated[0])).toBe(false)
  authorized = false
  await expect(
    frozenDefinitions(ctx, frozen, {
      streamId: 'stream' as never,
      generation: 1,
    }),
  ).rejects.toThrow('Access revoked')
})

test('a qualified alias of an admin-only grouped built-in uses only MCP behavior', async () => {
  const meta = {
    name: 'status',
    nameOverride: 'shell_output',
    inputSchema: '{"type":"object","properties":{"id":{"type":"string"}}}',
  }
  const server = { ...mcpServer, label: '', tools: [meta] }
  const key = mcpToolSelectionKey(server, meta)
  const invoker = { role: 'user' }
  const manifest = manifestFor({
    agent: { tools: [key] },
    invoker,
    mcpServers: [server],
  })
  expect(manifest.names.map(providerToolName)).toEqual(['shell_output'])
  expect(manifest.shell).toBeUndefined()
  expect(manifest.mcp?.[0]?.toolName).toBe('status')
  const tools = await getEnabledTools(manifest, session,
    { settings: null, mcpServers: [server] } as never)
  expect(Object.keys(tools)).toEqual(manifest.names)
  expect(tools.shell_output).toBeUndefined()

  const stale = manifestFor({
    agent: { tools: ['shell', key] },
    invoker,
    mcpServers: [server],
  })
  expect(stale.names).toEqual([])
})
