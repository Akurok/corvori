import { createOperationPlan } from '@cv/convex/model/stream/operations'
import { getEnabledTools } from '@cv/convex/model/tool/build'
import type { ManifestInput } from '@cv/convex/model/tool/manifest'
import { resolveToolManifest } from '@cv/convex/model/tool/manifest'
import { directMcpExecutionName, mcpToolSelectionKey } from '@cv/core/mcp-tool-selection'
import { BUILTIN_TOOL_NAMES, normalizeToolSelection, TOOL_CAPABILITIES } from '@cv/core/tool-capabilities'
import { canReplayToolContext, contextDependencies, contextEnabled } from '@cv/core/tool-context'
import { expect, test } from 'bun:test'

const server = {
  id: 'local',
  recordId: 'server',
  label: 'Kit',
  transport: 'stdio',
  command: 'fixture',
  url: '',
  enabled: true,
  toolkitId: 'toolkit',
  brokerEnabled: true,
  catalogId: 'catalog',
  tools: [{ name: 'work', inputSchema: '{"type":"object"}' }],
}
function input(
  tools: string[],
  extra: Partial<ManifestInput> = {},
): ManifestInput {
  return {
    agent: { tools },
    invoker: { role: 'admin' },
    session: { mode: 'plan', workspace: { workspaceId: 'workspace' } },
    resources: {
      mcpServers: [server],
      settings: {
        webSearchInstances: [
          { engine: 'searxng', url: 'https://search.example' },
        ],
      },
    },
    spawnableAgents: [{ name: 'Research' }],
    availability: {
      memories: true,
      skills: true,
      storedMcpOutput: true,
    },
    ...extra,
  } as ManifestInput
}

test('every built-in is uniquely registered and its factory builds the selected capability', async () => {
  expect(new Set(BUILTIN_TOOL_NAMES).size).toBe(BUILTIN_TOOL_NAMES.length)
  for (const capability of TOOL_CAPABILITIES) {
    const manifest = resolveToolManifest(input([capability.name]))
    expect(manifest.names).toEqual([...capability.tools])
    const tools = await getEnabledTools(
      manifest,
      { _id: 'session', workspace: { workspaceId: 'workspace' } } as never,
      null,
      {
        ctx: {} as never,
        agentId: 'agent' as never,
        messageId: 'message' as never,
        execution: { streamId: 'stream' as never, generation: 1 },
      },
    )
    expect(Object.keys(tools)).toEqual([...capability.tools])
  }
})

test('document delegation requires both toggles and scopes child tools', () => {
  const ordinary = input(['search_documents', 'task'], { spawnableAgents: [] })
  const manifest = resolveToolManifest(ordinary)
  expect(manifest.names).toEqual(['search_documents', 'task', 'send_message'])
  expect(manifest.taskRoster).toContain('document_ids')
  const delegated = resolveToolManifest(input(['shell', 'task', 'search_documents'], {
    session: { documentTargets: ['document' as never] },
  }))
  expect(delegated.names).toEqual([
    'get_document_outline',
    'read_document',
    'create_document',
    'edit_document',
    'add_document_asset',
  ])
})

test('selected memory tools are available with automatic recall off', () => {
  const agent = { tools: ['update_memory', 'search_memories'], memoriesEnabled: false }
  expect(resolveToolManifest(input([], { agent })).names).toEqual([
    'search_memories',
    'update_memory',
  ])
})

test('an unavailable embedding index blocks both selected memory tools', () => {
  const selected = ['update_memory', 'search_memories']
  const manifest = resolveToolManifest(
    input(selected, { availability: { memories: false } }),
  )
  expect(manifest.names).toEqual([])
})

test('configured resources never grant unselected built-ins or delegation context', () => {
  const manifest = resolveToolManifest(input([]))
  expect(manifest.names).toEqual([])
  expect(manifest.taskRoster).toBeUndefined()
  expect(resolveToolManifest(input(['write_file', 'edit_file'])).names).toEqual(
    [],
  )
  expect(
    normalizeToolSelection([
      'write_file',
      'edit_file',
      'shell_output',
      'plan',
      'todo',
      'shell',
      'other_work',
    ]),
  ).toEqual(['plan', 'todo', 'shell', 'other_work'])
})

test('selected MCP access distinguishes missing, undiscovered, empty, and stored-output-only resources', () => {
  const manifest = (mcpServers: unknown[], availability = {}) =>
    resolveToolManifest(
      input(['mcp_access'], {
        resources: { settings: null, mcpServers } as never,
        availability,
      }),
    ).names
  expect(manifest([])).toEqual([])
  expect(manifest([server])).toEqual([
    'search_mcp_tools',
    'call_mcp_tool',
    'mcp_protocol',
    'read_mcp_output',
  ])
  expect(manifest([{ ...server, tools: [], catalogCount: 0 }])).toEqual([
    'search_mcp_tools',
    'mcp_protocol',
    'read_mcp_output',
  ])
  expect(
    manifest([{ ...server, tools: undefined, catalogId: undefined }]),
  ).toContain('call_mcp_tool')
  expect(manifest([{ ...server, enabled: false }])).toEqual([])
  expect(manifest([{ ...server, toolkitId: undefined }])).toEqual([])
  expect(manifest([], { storedMcpOutput: true })).toEqual(['read_mcp_output'])
})

test('skill tools require a readable catalog entry', () => {
  expect(
    resolveToolManifest(input(['skills'], { availability: {} })).names,
  ).toEqual([])
  expect(
    resolveToolManifest(input(['skills'], { availability: { skills: true } }))
      .names,
  ).toEqual(['list_skills', 'read_skill'])
  expect(resolveToolManifest(input(['skills'])).names).toEqual([
    'list_skills',
    'read_skill',
  ])
  expect(
    resolveToolManifest(
      input(['skills'], { invoker: { role: 'user' } as never }),
    ).names,
  ).toEqual([])
})

test('explicit direct tools remain independent and cannot shadow capability keys or disabled built-ins', () => {
  const direct = {
    ...server,
    toolkitId: undefined,
    brokerEnabled: false,
    label: 'Docs',
  }
  expect(
    resolveToolManifest(
      input([mcpToolSelectionKey(direct, direct.tools[0]!)], {
        resources: { settings: null, mcpServers: [direct] } as never,
      }),
    ).names,
  ).toEqual([directMcpExecutionName(direct, direct.tools[0]!)])
  for (const name of [
    ...BUILTIN_TOOL_NAMES,
    ...TOOL_CAPABILITIES.map((row) => row.name),
  ]) {
    const collision = { ...direct, label: '', tools: [{ name }] }
    const manifest = resolveToolManifest(
      input([name], {
        resources: { settings: null, mcpServers: [collision] } as never,
      }),
    )
    expect(manifest.mcp).toBeUndefined()
  }
})

test('subagent and filesystem requirements narrow selected groups', () => {
  const tools = TOOL_CAPABILITIES.map((row) => row.name)
  const child = resolveToolManifest(
    input(tools, { session: { mode: 'plan', parent: {} } as never }),
  )
  for (const name of [
    'task',
    'send_message',
    'ask',
    'write_plan',
    'edit_plan',
  ]) {
    expect(child.names).not.toContain(name)
  }
  expect(child.names).toContain('read_file')
  expect(child.names).toContain('shell')
  const user = resolveToolManifest(
    input(tools, { invoker: { role: 'user' } as never }),
  )
  for (const name of [
    'read_file',
    'write_file',
    'shell',
    'list_skills',
    'read_skill',
    'write_plan',
    'mcp_protocol',
  ]) {
    expect(user.names).not.toContain(name)
  }
})

test('snapshot capture reuses the frozen manifest until reset', () => {
  const frozen = { version: 1, names: ['read_file'] }
  const data = {
    ...input(['shell', 'mcp_access', 'skills']),
    stream: { command: { kind: 'invoke' } },
    prompts: { own: [], library: [] },
    mcpServers: [],
    settings: null,
    sessionCache: { tools: frozen, historyPresentation: {} },
    agent: { tools: ['shell', 'mcp_access', 'skills'] },
  }
  const plan = createOperationPlan(data as never, frozen)
  expect(plan.snapshotPatch()).toBeNull()
  const current = resolveToolManifest(input(['shell', 'mcp_access', 'skills']))
  const uncached = createOperationPlan(
    { ...data, sessionCache: null } as never,
    current,
  )
  expect(uncached.snapshotPatch()?.tools).toBe(current)
})

test('context policy hides disabled, incompatible, foreign, and unstamped notes without suppressing evidence', () => {
  const note = {
    type: 'skills',
    sender: { id: 'agent' },
    extra: { capabilities: ['list_skills', 'read_skill'] },
  }
  expect(canReplayToolContext(note, [], 'agent', 7)).toBe(false)
  expect(canReplayToolContext(note, ['list_skills'], 'agent', 7)).toBe(false)
  expect(
    canReplayToolContext(note, ['list_skills', 'read_skill'], 'agent', 7),
  ).toBe(true)
  expect(
    canReplayToolContext(note, ['list_skills', 'read_skill'], 'other', 7),
  ).toBe(false)
  expect(
    canReplayToolContext(
      { ...note, extra: undefined },
      ['list_skills'],
      'agent',
      7,
    ),
  ).toBe(false)
  expect(
    canReplayToolContext({ ...note, type: undefined }, [], 'agent', 7),
  ).toBe(true)
  expect(canReplayToolContext(note, [], 'agent', 6)).toBe(true)
  expect(contextEnabled('workspace', ['read_skill'])).toBe(false)
  expect(contextEnabled('mcp', ['read_mcp_output'])).toBe(false)
  expect(contextEnabled('mcp', ['docs_work'])).toBe(true)
  expect(contextDependencies('mcp', ['read_file', 'docs_work'])).toEqual([
    'docs_work',
  ])
})
