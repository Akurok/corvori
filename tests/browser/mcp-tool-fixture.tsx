import { GrowOnly } from '@/components/chat/messages/grow-only'
import { ToolPartBlock } from '@/components/chat/messages/tools/tool-part-block'
import { StreamStoreProvider } from '@/hooks/chat/stream'
import { mcpResult, mcpResultPreview } from '@cv/core/types/mcp-result'
import type { ToolUIPart } from 'ai'
import { ConvexProvider, type ConvexReactClient } from 'convex/react'
import { type FunctionReference, getFunctionName } from 'convex/server'

const client = {
  watchQuery(
    reference: FunctionReference<'query'>,
    args: { toolCallId?: string },
  ) {
    return {
      onUpdate: () => () => {},
      localQueryResult: () =>
        getFunctionName(reference) === 'chat:getToolOutputUrl'
          ? `${location.origin}/${args.toolCallId}.json`
          : null,
      localQueryLogs: () => [],
      journal: () => undefined,
    }
  },
} as unknown as ConvexReactClient

/** Exercises the production output loader and tool block without a backend. */
export function McpToolFixture() {
  const params = new URLSearchParams(location.search)
  const tool = params.get('tool') ?? 'call_mcp_tool'
  const inline = params.has('inline')
  const output = mcpResult(
    tool === 'mcp_protocol'
      ? { content: [], initialization: { instructions: 'Fixture instructions' } }
      : { content: [{ type: 'text', text: 'Retained output' }] },
    { serverId: 'fixture', name: 'binary_session' },
  )
  const part = {
    type: `tool-${tool}`,
    toolCallId: 'mcp-output',
    state: 'output-available',
    input: tool === 'call_mcp_tool'
      ? { tool: 'binary_session', arguments: {} }
      : { server: 'REA', method: 'get_server_info' },
    output: inline ? output : mcpResultPreview(output),
    ...(inline ? {} : { outputRef: 'stored-result' }),
    ...(params.has('progress')
      ? {
        mcpProgress: {
          message: 'ghidra_startup: Waiting for Ghidra startup (20s elapsed)',
          progress: 3,
        },
      }
      : {}),
  } as ToolUIPart
  const scenario = params.get('scenario')
  const parts = scenario === 'builtins'
    ? builtInParts()
    : scenario === 'structured'
    ? [structuredPart()]
    : scenario === 'errors'
    ? errorParts()
    : [part]

  return (
    <ConvexProvider client={client}>
      <StreamStoreProvider>
        <main className='mx-auto w-full max-w-xl p-4'>
          {parts.map((entry) => (
            <GrowOnly key={entry.toolCallId} data-testid={`grow-${entry.toolCallId}`}>
              <ToolPartBlock part={entry} messageId='fixture' />
            </GrowOnly>
          ))}
        </main>
      </StreamStoreProvider>
    </ConvexProvider>
  )
}

function completedPart(
  name: string,
  toolCallId: string,
  input: unknown,
  output: unknown,
  outputRef?: string,
): ToolUIPart {
  return {
    type: `tool-${name}`,
    toolCallId,
    state: 'output-available',
    input,
    output,
    ...(outputRef && { outputRef }),
  } as ToolUIPart
}

function builtInParts(): ToolUIPart[] {
  const reference = 'attachment:example/notes.pdf'
  return [
    {
      type: 'tool-copy_attachment',
      toolCallId: 'running-copy',
      state: 'input-available',
      input: { reference, destination: 'session://draft.pdf' },
    },
    completedPart('copy_attachment', 'copy', { reference }, {
      filename: 'notes.pdf',
      path: 'session://attachments/notes (2).pdf',
      byteLength: 1024,
    }),
    completedPart('info', 'info', { name: 'shell' }, JSON.stringify({
      description: 'Runs a workspace command.',
      inputSchema: { properties: { cmd: {} } },
    })),
    completedPart('info', 'no-description', { name: 'list' }, {}),
    completedPart('info', 'stored-info', { name: 'read_file' }, '[truncated]', 'ref'),
    completedPart('list', 'list', {}, [
      { name: 'read_file', description: 'Reads a workspace file.' },
      { name: 'shell', description: 'Runs a workspace command.' },
    ]),
    completedPart('search_mcp_tools', 'empty', { query: 'missing' }, { tools: [] }),
    completedPart('search_mcp_tools', 'page', { query: 'read' }, {
      tools: [{ name: 'first' }, { name: 'second' }],
      total: 15,
      nextCursor: 'another-page',
    }),
    completedPart('search_mcp_tools', 'definition', { tool: 'read' }, '{"name":"read"}'),
    completedPart('search_mcp_tools', 'stored-search', {}, '[truncated]', 'ref'),
  ]
}

function structuredPart() {
  const coverage = { status: 'complete-within-view', examined: 57 }
  const items = Array.from({ length: 11 }, (_, i) => ({
    value: `word ${i + 1}`,
    source_index: i,
  }))
  const output = mcpResult({
    structuredContent: {
      summary: {
        evidence_id:
          'ev_210a544a491a044fcca44d126468bf6ac106564c2d93d39ad1f3fec19e7c5526',
        evidence_format: 2,
        coverage,
        items,
      },
      delivery: { mode: 'inline', complete: true },
    },
    content: [
      {
        type: 'text',
        text: JSON.stringify({
          delivery: { complete: true, mode: 'inline' },
          summary: {
            items,
            coverage,
            evidence_format: 2,
            evidence_id:
              'ev_210a544a491a044fcca44d126468bf6ac106564c2d93d39ad1f3fec19e7c5526',
          },
        }),
      },
      { type: 'text', text: 'Distinct server output' },
      { type: 'text', text: '{"notice":"Distinct server JSON"}' },
      { type: 'text', text: `Long output ${'x'.repeat(3_000)}` },
      {
        type: 'resource_link',
        name: 'complete-evidence',
        uri: 'https://never-fetch.invalid/evidence',
      },
      { type: 'resource_link', uri: 'rea://evidence/unnamed' },
    ],
    _meta: { trace: 'metadata must stay hidden' },
  }, { serverId: 'fixture', name: 'rea.search_strings' })
  return completedPart('call_mcp_tool', 'structured', {
    tool: 'rea.search_strings',
    arguments: { pattern: 'limux' },
  }, output)
}

function errorParts(): ToolUIPart[] {
  const mcpErrorOutput = mcpResult({
    isError: true,
    structuredContent: { error: { code: 'E_SEARCH', detail: 'Invalid query' } },
    content: [],
  }, { serverId: 'fixture', name: 'rea.search_strings' })

  return [
    completedPart('call_mcp_tool', 'mcp-is-error', {
      tool: 'rea.search_strings',
      arguments: { pattern: '[' },
    }, mcpErrorOutput),
    {
      type: 'tool-call_mcp_tool',
      toolCallId: 'tool-output-error',
      state: 'output-error',
      input: { tool: 'rea.search_strings', arguments: { extra: true } },
      errorText:
        'MCP arguments rejected: data must NOT have additional properties ("extra") while validating rea.search_strings input schema\nSecond error line with diagnostic details',
    } as ToolUIPart,
  ]
}
