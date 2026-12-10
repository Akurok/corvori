import { RippleButton } from '@/components/ui/ripple-button'
import { SegmentedSwitch } from '@/components/ui/segmented-switch'
import type { ActiveModelSettingsState } from '@/hooks/chat/model-settings'
import { useModels } from '@/hooks/chat/models'
import type { AgentPickerOption } from '@/hooks/chat/participants'
import { useProviderDiscoveryCoordinator } from '@/hooks/chat/provider-discovery'
import { useSettings, useSettingsUpdate } from '@/hooks/chat/settings'
import { toastError } from '@/lib/notifications'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { PickerOrganization } from '@cv/convex/validators/userCategories'
import { parseModelReference } from '@cv/core/model-reference'
import { ArrowLeftIcon, ChevronRightIcon, CpuIcon, XIcon } from '@/components/ui/icons'

import type { PickerEntry } from './groups'
import { PickerLibrary } from './library'
import { ReasoningButtons } from './reasoning-buttons'

const agentScopes = [
  { value: 'all', label: 'All agents' },
  { value: 'linked', label: 'In this chat' },
] as const

const modelGroupings = [
  { value: 'provider', label: 'Provider' },
  { value: 'custom', label: 'My categories' },
] as const

type PickerViewProps = {
  onClose?: () => void
  onSelect: (entry: PickerEntry) => void
  organization?: PickerOrganization
  selected?: string
}

type AgentsViewProps = PickerViewProps & {
  options: AgentPickerOption[]
  sessionId?: Id<'sessions'>
  canFilter: boolean
  showAll: boolean
  onScopeChange: (value: boolean) => void
  browse?: BrowseModelsProps
}

export function AgentsPickerView({
  options,
  sessionId,
  canFilter,
  showAll,
  onScopeChange,
  browse,
  ...library
}: AgentsViewProps) {
  const showingAll = !canFilter || showAll
  const entries: PickerEntry[] = options.filter((option) => showingAll || option.linked)
    .map((option) => ({
      identity: { kind: 'agent', ref: option.id, sessionId },
      label: option.name,
      avatarId: option.avatarId,
    }))
  return (
    <>
      <PickerHeading title='Agents' close={library.onClose} />
      <PickerLibrary
        {...library}
        kind='agent'
        entries={entries}
        controls={
          <AgentScope
            disabled={!canFilter}
            showAll={showingAll}
            onChange={onScopeChange}
          />
        }
      />
      {browse && <BrowseModels {...browse} />}
    </>
  )
}

type AgentScopeProps = {
  disabled: boolean
  showAll: boolean
  onChange: (value: boolean) => void
}

function AgentScope({ disabled, showAll, onChange }: AgentScopeProps) {
  return (
    <SegmentedSwitch
      aria-label='Agent scope'
      disabled={disabled}
      options={agentScopes}
      value={showAll ? 'all' : 'linked'}
      onChange={(scope) => onChange(scope === 'all')}
    />
  )
}

type BrowseModelsProps = {
  model: ActiveModelSettingsState['model']
  onClick: () => void
  ref: React.Ref<HTMLButtonElement>
}

function modelLabel(model: ActiveModelSettingsState['model']) {
  return model?.label ?? (model && parseModelReference(model.id).modelId)
}

function BrowseModels({ model, onClick, ref }: BrowseModelsProps) {
  return (
    <div className='border-border grid shrink-0 border-t pt-2'>
      <RippleButton
        aria-label='Browse models'
        className='min-w-0 justify-start'
        onClick={onClick}
        ref={ref}
        variant='input'
      >
        <CpuIcon />
        <span className='min-w-0 flex-1 truncate text-left'>
          {modelLabel(model) ?? 'Browse models'}
        </span>
        <ChevronRightIcon />
      </RippleButton>
    </div>
  )
}

type ModelsViewProps = Omit<PickerViewProps, 'selected'> & {
  compact: boolean
  settings: ActiveModelSettingsState
  discover: boolean
  pending: boolean
  onBack?: () => void
  backRef: React.Ref<HTMLButtonElement>
}

export function ModelsPickerView(
  { compact, settings, discover, pending, onBack, backRef, ...library }: ModelsViewProps,
) {
  const { models, isLoading } = useModels()
  const grouping = useSettings()?.modelPickerGrouping ?? 'provider'
  useProviderDiscoveryCoordinator(discover)
  const entries: PickerEntry[] = models.map((model) => {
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
  })
  return (
    <>
      <PickerHeading
        title='Models'
        close={library.onClose}
        back={onBack}
        backRef={backRef}
      />
      {settings.modelOverridden && (
        <div className='text-muted-foreground flex min-w-0 shrink-0 gap-2 px-1 text-xs'>
          <span className='shrink-0'>Model (Overridden)</span>
          <span className='min-w-0 truncate'>{modelLabel(settings.model)}</span>
        </div>
      )}
      <PickerLibrary
        {...library}
        kind='model'
        entries={entries}
        selected={settings.model?.id}
        grouping={grouping}
        loading={isLoading}
        pending={pending || !settings.editable || settings.modelOverridden}
        controls={<ModelGrouping grouping={grouping} />}
      />
      <ReasoningButtons
        settings={settings}
        disabled={pending}
        size={compact ? undefined : 'sm'}
      />
    </>
  )
}

function ModelGrouping({ grouping }: { grouping: 'provider' | 'custom' }) {
  const updateSettings = useSettingsUpdate()
  return (
    <SegmentedSwitch
      aria-label='Group models by'
      options={modelGroupings}
      value={grouping}
      onChange={(next) => {
        void updateSettings({ patch: { modelPickerGrouping: next } }).catch((error) =>
          toastError(error, 'Could not change model grouping')
        )
      }}
    />
  )
}

type HeadingProps = {
  title: string
  close?: () => void
  back?: () => void
  backRef?: React.Ref<HTMLButtonElement>
}

function PickerHeading({ title, close, back, backRef }: HeadingProps) {
  return (
    <div className='flex min-h-8 shrink-0 items-center gap-1'>
      {back && (
        <RippleButton
          aria-label='Back to agents'
          onClick={back}
          ref={backRef}
          size='icon-sm'
          variant='stealth'
        >
          <ArrowLeftIcon />
        </RippleButton>
      )}
      <h2 className='flex-1 pl-1 font-medium'>{title}</h2>
      {close && (
        <RippleButton
          aria-label='Close picker'
          onClick={close}
          size='icon-sm'
          variant='stealth'
        >
          <XIcon />
        </RippleButton>
      )}
    </div>
  )
}
