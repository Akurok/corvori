import { AgentFiles } from '@/components/chat/skills/agent-files'
import type { Id } from '@cv/convex/_generated/dataModel'
import type { Control } from 'react-hook-form'

import type { AgentFormValues } from './agent-form'
import { BehaviorGeneralSettings } from './behavior-settings'
import { ContextSettings } from './context-settings'

type AgentBehaviorTabProps = {
  editorKey: string | null
  control: Control<AgentFormValues>
  agentId?: Id<'agents'>
}

export function AgentBehaviorTab({
  editorKey,
  control,
  agentId,
}: AgentBehaviorTabProps) {
  return (
    <>
      <BehaviorGeneralSettings key={editorKey ?? 'none'} control={control} />
      <ContextSettings control={control} />
      <AgentFiles agentId={agentId} />
    </>
  )
}
