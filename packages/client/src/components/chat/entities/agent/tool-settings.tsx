import { SearchInput, Tabs } from '@/components/ui'
import { useTools } from '@/hooks/chat'
import { api } from '@cv/convex/_generated/api'
import { useQuery } from 'convex/react'
import { toggleToolSelection } from '@cv/core/tool-capabilities'
import { useState } from 'react'
import type { Control } from 'react-hook-form'
import { useController } from 'react-hook-form'

import { ShellSettings } from '../shell-settings'
import type { AgentFormValues } from './agent-form'
import { AutoApproveSettings } from './auto-approve-settings'
import { ToolSelectionList } from './tool-selection-list'
import { selectionName, type ToolSelectionRow, toolSelectionState } from './tool-selection-state'

export function ToolSettings({
  control,
}: {
  control: Control<AgentFormValues>
}) {
  const [tab, setTab] = useState('tools')

  const { tools: availableTools, isLoading } = useTools()
  const { field: toolsField } = useController({ control, name: 'tools' })
  const { field: shellField } = useController({ control, name: 'shell' })
  const state = useQuery(api.memories.model)
  const { choices, enabled, builtinTools, mcpTools } = toolSelectionState(
    toolsField.value,
    availableTools,
  )

  const warning = 'Agent memories are disabled. Set up an embedding model in Memories.'
  const selectable = state?.active ? builtinTools : builtinTools.map(tool =>
    tool.category === 'memory' ? { ...tool, warning } : tool,
  )

  function toggleTools(tools: readonly ToolSelectionRow[]) {
    const targets = tools.filter(tool => !tool.warning)
    toolsField.onChange(
      toggleToolSelection(
        choices,
        targets.map(selectionName),
        availableTools.map(tool => ({ name: selectionName(tool) })),
      ),
    )
  }

  return (
    <Tabs
      variant="hug"
      value={tab}
      onValueChange={setTab}
      className="min-h-0 min-w-0 flex-1"
    >
      <Tabs.List
        aria-label="Tool settings"
        className="bg-background shrink-0"
      >
        <Tabs.Trigger value="tools">Tools</Tabs.Trigger>
        <Tabs.Trigger value="mcp">MCP</Tabs.Trigger>
        <Tabs.Trigger value="approvals">Approvals</Tabs.Trigger>
      </Tabs.List>
      <Tabs.Panels className="overflow-clip *:max-h-full *:min-h-0 *:overflow-y-auto">
        <Tabs.Content value="tools" resetScrollOnExit>
          <ToolSelectionList
            tools={selectable}
            enabled={enabled}
            onToggle={toggleTools}
            label="All built-in tools"
            grouped
          />
        </Tabs.Content>
        <Tabs.Content value="mcp" resetScrollOnExit>
          <McpToolSettings
            tools={mcpTools}
            enabled={enabled}
            onToggle={toggleTools}
            isLoading={isLoading}
          />
        </Tabs.Content>
        <Tabs.Content value="approvals" resetScrollOnExit>
          <ShellSettings
            override
            value={shellField.value}
            onChange={shellField.onChange}
          />
          <AutoApproveSettings control={control} />
        </Tabs.Content>
      </Tabs.Panels>
    </Tabs>
  )
}

function McpToolSettings({
  tools,
  enabled,
  onToggle,
  isLoading,
}: {
  tools: ToolSelectionRow[]
  enabled: Set<string>
  onToggle: (tools: readonly ToolSelectionRow[]) => void
  isLoading: boolean
}) {
  const [search, setSearch] = useState('')
  const query = search.trim().toLowerCase()
  const filtered = tools.filter((tool) =>
    `${tool.name} ${tool.description ?? ''}`.toLowerCase().includes(query)
  )

  return (
    <>
      <div className="px-4 py-3">
        <SearchInput
          aria-label="Search discovered MCP tools"
          clearLabel="Clear MCP tool search"
          placeholder="Search MCP tools…"
          value={search}
          onValueChange={setSearch}
        />
      </div>
      {filtered.length > 0 ? (
        <ToolSelectionList
          tools={filtered}
          enabled={enabled}
          onToggle={onToggle}
          label={query ? 'All matching MCP tools' : 'All MCP tools'}
        />
      ) : (
        <p className="text-muted-foreground px-4 py-3 text-sm" role="status">
          {isLoading
            ? 'Loading MCP tools…'
            : tools.length === 0
              ? 'No MCP tools discovered.'
              : 'No MCP tools match your search.'}
        </p>
      )}
    </>
  )
}
