import { SettingsList } from '@/components/ui'
import { approvalPathsError } from '@cv/core/workspace/path-policy'
import type { Control } from 'react-hook-form'
import { useController } from 'react-hook-form'

import type { AgentFormValues } from './agent-form'
import { PathApprovalList, ShellApprovalList } from './approval-list'

export function AutoApproveSettings({
  control,
}: {
  control: Control<AgentFormValues>
}) {
  const { field: shellField } = useController({
    control,
    name: 'autoApproveShell',
  })
  const { field: pathsField } = useController({
    control,
    name: 'autoApprovePaths',
  })

  return (
    <SettingsList>
      <SettingsList.Item
        label={<span className='font-semibold'>Auto approve</span>}
        description='Actions this agent may take without your explicit approval.'
        unclickable
        unhoverable
      />
      <ShellApprovalList
        className='pl-8'
        values={shellField.value}
        onChange={shellField.onChange}
        placeholder='git checkout'
      />
      <PathApprovalList
        className='pl-8'
        values={pathsField.value ?? []}
        onChange={pathsField.onChange}
        placeholder='path'
        validate={approvalPathsError}
      />
    </SettingsList>
  )
}
