import { md } from '@/components/markdown/renderer'
import { SettingsList } from '@/components/ui'
import { type Control, Controller } from 'react-hook-form'

import { ShellSettings } from '../shell-settings'
import { McpSettings } from './mcp-settings'
import type { SettingsFormValues } from './settings-schema'
import { WebSearchSettings } from './web-search-settings'

type ToolsSettingsProps = {
  control: Control<SettingsFormValues>
}

export function ToolsSettings({ control }: ToolsSettingsProps) {
  return (
    <>
      <SettingsList>
        <Controller
          control={control}
          name='allowInteractiveShells'
          render={({ field }) => (
            <SettingsList.Switch
              label='Allow interactive shells for agents'
              description={md`
                Allow commands run by agents to wait for your input. \\
                (Experimental, may introduce side effects such as delays)
              `}
              checked={field.value}
              onCheckedChange={field.onChange}
            />
          )}
        />
        <Controller
          control={control}
          name='allowSandboxNetworkAccess'
          render={({ field }) => (
            <SettingsList.Switch
              label='Allow sandbox network access'
              description={md`
                Let shell commands reach the internet even when run
                inside the sandbox.
              `}
              checked={field.value}
              onCheckedChange={field.onChange}
            />
          )}
        />
      </SettingsList>
      <Controller
        control={control}
        name='shell'
        render={({ field }) => (
          <ShellSettings value={field.value} onChange={field.onChange} />
        )}
      />
      <WebSearchSettings control={control} />
      <McpSettings control={control} />
    </>
  )
}
