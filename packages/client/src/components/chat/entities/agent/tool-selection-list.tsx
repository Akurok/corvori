import { SettingsList } from '@/components/ui'
import { Fragment } from 'react'

import { selectionName, type ToolSelectionRow } from './tool-selection-state'

const CATEGORY_LABELS: Record<string, string> = {
  web: 'Web',
  workspace: 'Workspace',
  planning: 'Planning',
  'mcp-skills': 'MCP & Skills',
}

function categoryLabel(key: string): string {
  return CATEGORY_LABELS[key] ?? key.charAt(0).toUpperCase() + key.slice(1)
}

function groupByCategory(tools: readonly ToolSelectionRow[]) {
  const groups = new Map<string, ToolSelectionRow[]>()
  for (const tool of tools) {
    const key = tool.category ?? 'general'
    const list = groups.get(key) ?? []
    list.push(tool)
    groups.set(key, list)
  }
  return [...groups.entries()]
}

type ToolSelectionProps = {
  tools: readonly ToolSelectionRow[]
  enabled: ReadonlySet<string>
  onToggle: (tools: readonly ToolSelectionRow[]) => void
}

type ToolSelectionListProps = ToolSelectionProps & {
  label: string
  grouped?: boolean
}

export function ToolSelectionList({
  tools,
  enabled,
  onToggle,
  label,
  grouped = false,
}: ToolSelectionListProps) {
  const groups: [string, readonly ToolSelectionRow[]][] = grouped
    ? groupByCategory(tools)
    : [['mcp', tools]]

  return (
    <SettingsList>
      <ToolGroupCheckbox
        label={label}
        tools={tools}
        enabled={enabled}
        onToggle={onToggle}
      />
      {groups.map(([category, tools]) => (
        <Fragment key={category}>
          {grouped && (
            <ToolGroupCheckbox
              label={categoryLabel(category)}
              tools={tools}
              enabled={enabled}
              onToggle={onToggle}
            />
          )}
          {tools.map((meta) => (
            <SettingsList.Checkbox
              key={selectionName(meta)}
              className="pl-8"
              label={
                <span className="break-all">{meta.label ?? meta.name}</span>
              }
              description={(meta.description || meta.warning) && (
                <>
                  {meta.description && (
                    <span className="line-clamp-1" title={meta.description}>
                      {meta.description}
                    </span>
                  )}
                  {meta.warning && (
                    <span className='text-destructive block'>
                      {meta.warning}
                    </span>
                  )}
                </>
              )}
              checked={enabled.has(selectionName(meta))}
              disabled={!!meta.warning}
              onCheckedChange={() => onToggle([meta])}
            />
          ))}
        </Fragment>
      ))}
    </SettingsList>
  )
}

function ToolGroupCheckbox({
  label,
  tools,
  enabled,
  onToggle,
}: ToolSelectionProps & { label: string }) {
  const selectable = tools.filter(tool => !tool.warning)
  const enabledCount =
    selectable.filter(tool => enabled.has(selectionName(tool))).length
  const allOn = selectable.length > 0 && enabledCount === selectable.length

  return (
    <SettingsList.Checkbox
      label={<span className="font-semibold">{label}</span>}
      checked={allOn}
      indeterminate={enabledCount > 0 && !allOn}
      disabled={selectable.length === 0}
      onCheckedChange={() => onToggle(selectable)}
    />
  )
}
