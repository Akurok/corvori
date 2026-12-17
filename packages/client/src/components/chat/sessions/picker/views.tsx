import { SegmentedSwitch } from '@/components/ui/segmented-switch'
import { useModels } from '@/hooks/chat/models'
import type { AgentPickerOption } from '@/hooks/chat/participants'
import { useSettings, useSettingsUpdate } from '@/hooks/chat/settings'
import { toastError } from '@/lib/notifications'
import type { Id } from '@cv/convex/_generated/dataModel'
import { parseModelReference } from '@cv/core/model-reference'
import { type ComponentProps, useMemo } from 'react'

import type { PickerEntry } from './groups'
import { PickerLibrary } from './library'

const agentScopes = [
  { value: 'all', label: 'All agents' },
  { value: 'linked', label: 'In this chat' },
] as const

const modelGroupings = [
  { value: 'provider', label: 'Provider' },
  { value: 'custom', label: 'My categories' },
] as const

type ViewProps = Omit<
  ComponentProps<typeof PickerLibrary>,
  'kind' | 'controls' | 'entries' | 'grouping'
>

type AgentsViewProps = ViewProps & {
  options: AgentPickerOption[]
  sessionId?: Id<'sessions'>
  canFilter: boolean
  showAll: boolean
  onScopeChange: (value: boolean) => void
}

export function AgentsPickerView({
  options,
  sessionId,
  canFilter,
  showAll,
  onScopeChange,
  ...library
}: AgentsViewProps) {
  const showingAll = !canFilter || showAll
  const entries = useMemo<PickerEntry[]>(() => (
    options.filter((option) => showingAll || option.linked).map((option) => ({
      identity: { kind: 'agent', ref: option.id, sessionId },
      label: option.name,
      avatarId: option.avatarId,
    }))
  ), [options, sessionId, showingAll])

  return (
    <PickerLibrary
      {...library}
      kind='agent'
      entries={entries}
      controls={
        <SegmentedSwitch
          aria-label='Agent scope'
          disabled={!canFilter}
          options={agentScopes}
          value={showingAll ? 'all' : 'linked'}
          onChange={(scope) => onScopeChange(scope === 'all')}
        />
      }
    />
  )
}

export function ModelsPickerView({ loading, ...library }: ViewProps) {
  const { models, isLoading } = useModels()
  const settings = useSettings()
  const grouping = settings?.modelPickerGrouping ?? 'provider'
  const entries = useMemo<PickerEntry[]>(() => models.map((model) => {
    const { modelId } = parseModelReference(model.id)
    const provider = model.connectionName
      ?? (model.local ? 'Local Models' : 'Cloud Models')
    return {
      identity: { kind: 'model', ref: model.id },
      label: model.label ?? modelId,
      provider: { id: model.connectionId ?? provider, label: provider },
      searchId: modelId,
      unavailable: model.available === false,
    }
  }), [models])
  return (
    <PickerLibrary
      {...library}
      kind='model'
      entries={entries}
      grouping={grouping}
      loading={loading || isLoading || settings === undefined}
      controls={<ModelGrouping grouping={grouping} disabled={settings === undefined} />}
    />
  )
}

function ModelGrouping(
  { grouping, disabled }: { grouping: 'provider' | 'custom'; disabled: boolean },
) {
  const updateSettings = useSettingsUpdate()
  return (
    <SegmentedSwitch
      aria-label='Group models by'
      options={modelGroupings}
      value={grouping}
      disabled={disabled}
      onChange={(next) => {
        void updateSettings({ patch: { modelPickerGrouping: next } }).catch((error) =>
          toastError(error, 'Could not change model grouping')
        )
      }}
    />
  )
}
