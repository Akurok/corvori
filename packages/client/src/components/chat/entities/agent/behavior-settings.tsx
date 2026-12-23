import { OperationPromptList } from '@/components/chat/prompts/operation-prompt-list'
import { md } from '@/components/markdown'
import { SettingsList } from '@/components/ui'
import { usePromptItems } from '@/hooks/chat/prompts'
import type { MathMode, ScrollMode } from '@/lib/chat'
import { createDefaultCompactionPrompts, createDefaultImpersonationPrompts } from '@cv/convex/model/defaults'
import type { Control } from 'react-hook-form'
import { Controller } from 'react-hook-form'

import { promptHelp } from '../prompt-help'
import type { AgentFormValues } from './agent-form'
import { AgentPromptList } from './agent-prompt-list'
import { AgentReminderList } from './agent-reminder-list'
import { ModelOverrideSettings } from './model-override-settings'
import { OverrideLabel, OverrideSection } from './override-section'

export function BehaviorGeneralSettings({
  control,
}: {
  control: Control<AgentFormValues>
}) {
  const userCompaction = usePromptItems('compaction')
  const userImpersonation = usePromptItems('impersonation')

  return (
    <SettingsList>
      <SettingsList.Item
        unclickable
        unhoverable
        orientation='vertical'
        label='Prompts'
        help={promptHelp()}
      >
        <AgentPromptList control={control} />
      </SettingsList.Item>

      <SettingsList.Item
        unclickable
        unhoverable
        orientation='vertical'
        label='Reminders'
        help={md`
          Reminders are added to the conversation at intervals measured in
          agent steps (a turn can contain multiple steps). Add reminders for
          this agent or choose reminders from your library.
        `}
      >
        <AgentReminderList control={control} />
      </SettingsList.Item>

      <OverrideSection
        control={control}
        name='compactionPrompts'
        label='Compaction prompts'
        seed={() =>
          userCompaction.length
            ? userCompaction
            : createDefaultCompactionPrompts()}
      >
        {(value, onChange) => (
          <OperationPromptList
            prompts={value}
            onChange={onChange}
            kind='compaction'
            createDefaults={createDefaultCompactionPrompts}
          />
        )}
      </OverrideSection>

      <OverrideSection
        control={control}
        name='impersonationPrompts'
        label='Impersonation prompts'
        seed={() =>
          userImpersonation.length
            ? userImpersonation
            : createDefaultImpersonationPrompts()}
      >
        {(value, onChange) => (
          <OperationPromptList
            prompts={value}
            onChange={onChange}
            kind='impersonation'
            createDefaults={createDefaultImpersonationPrompts}
          />
        )}
      </OverrideSection>

      <Controller
        control={control}
        name='scrollMode'
        render={({ field }) => (
          <SettingsList.Select
            unclickable
            unhoverable
            label={<OverrideLabel>Scroll mode</OverrideLabel>}
            value={field.value ?? ''}
            onValueChange={(v) => field.onChange((v as ScrollMode) || null)}
            placeholder='Default'
          >
            <SettingsList.Select.Item value=''>
              Default
            </SettingsList.Select.Item>
            <SettingsList.Select.Item value='follow'>
              Follow
            </SettingsList.Select.Item>
            <SettingsList.Select.Item value='into-view'>
              Into View
            </SettingsList.Select.Item>
          </SettingsList.Select>
        )}
      />

      <Controller
        control={control}
        name='mathMode'
        render={({ field }) => (
          <SettingsList.Select
            unclickable
            unhoverable
            label={<OverrideLabel>Math rendering</OverrideLabel>}
            value={field.value ?? ''}
            onValueChange={(v) => field.onChange((v as MathMode) || null)}
            placeholder='Default'
          >
            <SettingsList.Select.Item value=''>
              Default
            </SettingsList.Select.Item>
            <SettingsList.Select.Item value='off'>Off</SettingsList.Select.Item>
            <SettingsList.Select.Item value='single'>
              Single $…$
            </SettingsList.Select.Item>
            <SettingsList.Select.Item value='double'>
              Double $$…$$
            </SettingsList.Select.Item>
          </SettingsList.Select>
        )}
      />
      <ModelOverrideSettings control={control} />
    </SettingsList>
  )
}
