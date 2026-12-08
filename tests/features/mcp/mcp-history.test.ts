import type { Id } from '@cv/convex/_generated/dataModel'
import { _getProviderHistory } from '@cv/convex/model/stream/reads'
import { directMcpExecutionName, mcpToolSelectionKey } from '@cv/core/mcp-tool-selection'
import { mcpServerSelection } from '@cv/core/types/mcp-catalog'
import { expect, test } from 'bun:test'
import { captureRequest } from '~/tests/helpers/provider-request'
import { skillRequests } from '~/tests/helpers/skill-requests'
import { skillsDatabase } from '~/tests/helpers/skills-db'

test('current MCP guidance crosses the frozen history boundary and other agents guidance stays scoped', async () => {
  const f = skillsDatabase()
  for (
    const [id, agent, time] of [
      ['own', 'agent-one', 6],
      ['other', 'agent-two', 7],
      ['current', 'agent-one', 20],
    ] as const
  ) {
    await f.db.insert('messages', {
      _id: id,
      sessionId: 'session',
      _creationTime: time,
      role: 'system',
      sender: { type: 'agent', id: agent },
      status: 'done',
      contextEligible: true,
      hidden: true,
      type: 'mcp',
      ...(id === 'current' && {
        extra: { anchorMessageId: 'output', anchorPartCount: 0 },
      }),
      selectedVersion: 1,
    })
    await f.db.insert('messageContents', {
      messageId: id,
      version: 1,
      segmentIndex: 0,
      parts: [{ type: 'text', text: `Guidance for ${agent}` }],
    })
  }
  const streamId = (await f.db.insert('streams', {
    agentId: 'agent-one',
    sessionId: 'session',
    generation: 1,
    contextBoundaryCreationTime: 10,
    command: { kind: 'invoke' },
    state: { phase: 'streaming', processingMessageId: 'output' },
  })) as Id<'streams'>
  const history = await _getProviderHistory(f.ctx, { streamId, generation: 1 })
  expect(history.map((message) => String(message._id))).toEqual([
    'own',
    'current',
  ])
  expect(history[1].parts).toEqual([
    { type: 'text', text: 'Guidance for agent-one' },
  ])
})

test('a fresh session with a direct MCP tool omits the catalog note until broker access is enabled', async () => {
  const f = skillRequests('/unused')
  try {
    await f.db.patch('session', { folderId: undefined, title: 'Fixture' })
    f.rows('mcpServers').push({
      _id: 'web',
      ownerId: 'owner',
      key: 'web',
      label: 'web',
      transport: 'http',
      url: 'http://fixture',
      enabled: true,
    })
    await f.db.insert('mcpTools', {
      serverId: 'web',
      name: 'fetch_js',
      inputSchema: '{"type":"object"}',
      order: 0,
    })
    const server = { id: 'web', label: 'web' }
    const meta = { name: 'fetch_js' }
    f.agent.tools = [mcpToolSelectionKey(server, meta)]
    const direct = (await f.nextTurn())!
    expect(direct.toolRuntime!.frozen.names).toEqual([
      directMcpExecutionName(server, meta),
    ])
    expect(direct.toolRuntime!.wireDefinitions.map(entry => entry.name))
      .toEqual([
        'web_fetch_js',
        'exec',
        'list',
        'info',
      ])
    const mcpNotes = () =>
      f.rows('messages').filter((row) => row.type === 'mcp')
    expect(mcpNotes()).toHaveLength(0)
    expect(JSON.stringify(direct.messages)).not.toContain('session://')

    f.agent.tools.push('mcp_access')
    const brokered = (await f.repeat())!
    expect(brokered.toolRuntime!.current.names).toContain('search_mcp_tools')
    expect(mcpNotes()).toHaveLength(1)
    const note = f
      .rows('messageContents')
      .find((row) => row.messageId === mcpNotes()[0]._id)
    expect(JSON.stringify(note?.parts)).toContain('MCP server catalog')
    expect(JSON.stringify(note?.parts)).not.toMatch(
      /search_mcp_tools|call_mcp_tool|mcp_protocol/,
    )
    expect(JSON.stringify(brokered.messages)).not.toContain('session://')
  } finally {
    f.restore()
  }
})

test('local MCP tools share the workspace note and losing local access hides it', async () => {
  const f = skillRequests('/repo')
  try {
    f.agent.home = { path: '/fixture-personal-home', revision: 1 }
    const server = { id: 'local', label: 'Local' }
    const meta = { name: 'inspect_file' }
    f.rows('mcpServers').push({
      ...server,
      _id: server.id,
      key: server.id,
      ownerId: 'owner',
      transport: 'stdio',
      command: 'fixture-mcp',
      enabled: true,
      brokerEnabled: true,
    })
    await f.db.insert('mcpTools', {
      ...meta,
      serverId: server.id,
      description: 'Inspect a file.',
      inputSchema: '{"type":"object"}',
      order: 0,
    })

    f.agent.tools = [mcpToolSelectionKey(server, meta)]
    const direct = (await f.nextTurn())!
    expect(
      JSON.stringify(direct.messages).match(
        /(?:agent|session|workspace):\/\//g,
      ),
    )
      .toEqual(['agent://', 'session://', 'workspace://'])
    const request = await captureRequest('openai', direct)
    expect(JSON.stringify(request.tools)).toContain('Inspect a file.')
    expect(JSON.stringify(request.tools)).not.toMatch(
      /(?:agent|session|workspace):\/\//,
    )

    f.agent.tools.push('mcp_access')
    const brokered = (await f.repeat())!
    const names = brokered.toolRuntime!.current.names
    expect(names).toContain('call_mcp_tool')
    expect(names).toContain('mcp_protocol')
    const discovery = JSON.stringify(brokered.toolRuntime!.discovery)
    expect(discovery).not.toMatch(
      /(?:agent|session|workspace):\/\/|For a literal URI/,
    )
    expect(f.rows('messages').filter((row) => row.type === 'workspace'))
      .toHaveLength(1)

    await f.db.patch(server.id, { transport: 'http', url: 'http://fixture' })
    const remote = (await f.repeat())!
    expect(remote.toolRuntime!.current.names).toEqual(names)
    expect(JSON.stringify(remote.messages)).not.toMatch(
      /(?:agent|session|workspace):\/\//,
    )

    f.agent.tools.push('process_attachments')
    const withAttachments = (await f.repeat())!
    expect(JSON.stringify(withAttachments.messages)).toContain('session://')

    await f.db.patch(server.id, { transport: 'stdio' })
    f.agent.tools = ['mcp_access', mcpServerSelection(server)]
    const brokerOnly = (await f.repeat())!
    expect(brokerOnly.toolRuntime!.current.names).not.toContain(
      directMcpExecutionName(server, meta),
    )
    expect(JSON.stringify(brokerOnly.messages)).toContain('session://')
  } finally {
    f.restore()
  }
})
