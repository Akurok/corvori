import type { AgentFormValues } from '@/components/chat/entities/agent/agent-form'
import { EMPTY_AGENT_FORM } from '@/components/chat/entities/agent/agent-form'
import { ToolSettings } from '@/components/chat/entities/agent/tool-settings'
import '@/globals.css'
import { mcpToolSelectionKey } from '@cv/core/mcp-tool-selection'
import { TOOL_CAPABILITIES } from '@cv/core/tool-capabilities'
import type { ConvexReactClient } from 'convex/react'
import { ConvexProvider } from 'convex/react'
import { getFunctionName } from 'convex/server'
import { useForm, useWatch } from 'react-hook-form'

const metadata = [
  ...TOOL_CAPABILITIES,
  {
    name: 'docs_lookup',
    selectionKey: mcpToolSelectionKey({ id: 'docs' }, { name: 'lookup' }),
    label: 'Docs lookup',
    category: 'mcp',
    description: 'An external MCP tool.',
  },
]
const collidingTool = {
  name: 'web_fetch',
  selectionKey: mcpToolSelectionKey({ id: 'web' }, { name: 'fetch' }),
  category: 'mcp',
  description: 'Fetch through the external MCP server.',
}

const client = {
  watchQuery(reference: Parameters<typeof getFunctionName>[0]) {
    return {
      onUpdate: () => () => {},
      localQueryResult: () =>
        getFunctionName(reference) === 'memories:model'
          ? { active: !location.search.includes('disabled') }
          : getFunctionName(reference) === 'tools:list'
          ? new URLSearchParams(location.search).has('collision')
            ? [...metadata, collidingTool]
            : metadata
          : undefined,
      localQueryLogs: () => [],
      journal: () => undefined,
    }
  },
} as unknown as ConvexReactClient

export function ToolSettingsFixture() {
  const saved = localStorage.getItem('tool-settings-fixture')
  const { control, getValues } = useForm<AgentFormValues>({
    defaultValues: {
      ...EMPTY_AGENT_FORM,
      tools: saved ? JSON.parse(saved) : [],
    },
  })
  const selection = useWatch({ control, name: 'tools' })
  return (
    <ConvexProvider client={client}>
      <main className="mx-auto flex h-[min(34rem,100dvh)] w-full max-w-xl flex-col overflow-hidden p-4">
        <ToolSettings control={control} />
        <button
          onClick={() =>
            localStorage.setItem(
              'tool-settings-fixture',
              JSON.stringify(getValues('tools')),
            )
          }
        >
          Save selection
        </button>
        <output aria-label="Saved selection">
          {JSON.stringify(selection)}
        </output>
      </main>
    </ConvexProvider>
  )
}
