import { Dialog, RippleButton, SettingsList } from '@/components/ui'
import type { Id } from '@cv/convex/_generated/dataModel'
import { Controller, type UseFormReturn } from 'react-hook-form'

import type { AgentFormValues } from './agent-form'
import { MemoryBank } from './memory-bank'

type MemorySettingsProps = {
  form: UseFormReturn<AgentFormValues>
  agentId?: Id<'agents'>
}

export function MemorySettings({ form, agentId }: MemorySettingsProps) {
  return (
    <SettingsList>
      <Controller
        control={form.control}
        name='memoriesEnabled'
        render={({ field }) => (
          <SettingsList.Switch
            label='Enable automatic memory recalling'
            checked={field.value === true}
            description='Look up relevant memories before replying. People in shared chats can see recalled excerpts.'
            onCheckedChange={field.onChange}
          />
        )}
      />
      {agentId && (
        <SettingsList.Item label='Memory bank' unclickable unhoverable>
          <Dialog>
            <Dialog.Trigger
              render={<RippleButton type='button' variant='outline' />}
            >
              Manage memories
            </Dialog.Trigger>
            <Dialog.Content className='flex h-[min(37rem,calc(100dvh-2rem))] flex-col overflow-hidden'>
              <Dialog.Title className='pr-8'>Agent memories</Dialog.Title>
              <MemoryBank key={agentId} agentId={agentId} />
            </Dialog.Content>
          </Dialog>
        </SettingsList.Item>
      )}
    </SettingsList>
  )
}
