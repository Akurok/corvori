import { SettingsAlert, SettingsList } from '@/components/ui'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { useQuery } from 'convex/react'
import { type Control, Controller } from 'react-hook-form'

import type { AgentFormValues } from './agent-form'
import { MemoryBank } from './memory-bank'
import { MemoryModel } from './memory-model'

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
  const state = useQuery(api.memories.model)
  const ready = !!state?.active
  return (
    <div className='flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'>
      <div className='max-h-[50%] shrink-0 overflow-y-auto'>
        {!searchMemoriesEnabled && (
          <SettingsAlert
            variant='warning'
            action={onEnableSearchMemories && (
              <SettingsAlert.Action
                aria-label='Enable Search memories'
                disabled={!ready}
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
                disabled={!ready}
                onClick={onEnableUpdateMemory}
              >
                Enable
              </SettingsAlert.Action>
            )}
          >
            The tool needed to manage memories is disabled.
          </SettingsAlert>
        )}
        {state && <MemoryModel key={state.active?.model} state={state} />}
        <SettingsList className='border-border/50 shrink-0 border-b'>
          <Controller
            control={control}
            name='memoriesEnabled'
            render={({ field }) => (
              <SettingsList.Switch
                label='Automatic memory recalling'
                checked={ready && field.value === true}
                disabled={!ready}
                description='Look up relevant memories before the agent replies.'
                onCheckedChange={field.onChange}
              />
            )}
          />
        </SettingsList>
      </div>
      {agentId
        ? (
          <MemoryBank
            key={agentId}
            control={control}
            agentId={agentId}
            generation={state?.active?.generation}
          />
        )
        : (
          <p className='text-muted-foreground p-4 text-sm'>
            Save this agent before managing memories.
          </p>
        )}
    </div>
  )
}
