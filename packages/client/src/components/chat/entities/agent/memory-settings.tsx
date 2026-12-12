import { SettingsAlert, SettingsList } from '@/components/ui'
import type { Id } from '@cv/convex/_generated/dataModel'
import { type Control, Controller } from 'react-hook-form'

import type { AgentFormValues } from './agent-form'
import { MemoryBank } from './memory-bank'

type MemorySettingsProps = {
  control: Control<AgentFormValues>
  agentId?: Id<'agents'>
  searchMemoriesEnabled: boolean
  updateMemoryEnabled: boolean
  onEnableSearchMemories?: () => void
  onEnableUpdateMemory?: () => void
}

export function MemorySettings({
  control,
  agentId,
  searchMemoriesEnabled,
  updateMemoryEnabled,
  onEnableSearchMemories,
  onEnableUpdateMemory,
}: MemorySettingsProps) {
  return (
    <div className='flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'>
      {!searchMemoriesEnabled && (
        <SettingsAlert
          variant='warning'
          action={onEnableSearchMemories && (
            <SettingsAlert.Action
              aria-label='Enable Search memories'
              onClick={onEnableSearchMemories}
            >
              Enable
            </SettingsAlert.Action>
          )}
        >
          The tool needed to search memories is disabled.
        </SettingsAlert>
      )}
      {!updateMemoryEnabled && (
        <SettingsAlert
          variant='warning'
          action={onEnableUpdateMemory && (
            <SettingsAlert.Action
              aria-label='Enable Update memory'
              onClick={onEnableUpdateMemory}
            >
              Enable
            </SettingsAlert.Action>
          )}
        >
          The tool needed to manage memories is disabled.
        </SettingsAlert>
      )}
      <SettingsList className='border-border/50 shrink-0 border-b'>
        <Controller
          control={control}
          name='memoriesEnabled'
          render={({ field }) => (
            <SettingsList.Switch
              label='Automatic memory recalling'
              checked={field.value === true}
              description='Look up relevant memories before the agent replies.'
              onCheckedChange={field.onChange}
            />
          )}
        />
      </SettingsList>
      {agentId
        ? <MemoryBank key={agentId} agentId={agentId} />
        : (
          <p className='text-muted-foreground p-4 text-sm'>
            Save this agent before managing memories.
          </p>
        )}
    </div>
  )
}
