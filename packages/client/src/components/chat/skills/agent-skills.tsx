import { SettingsAlert } from '@/components/ui'
import type { Id } from '@cv/convex/_generated/dataModel'

import { AgentFileAccess } from './agent-file-access'
import { SkillLibrary } from './skill-library'

export function AgentSkills({
  agentId,
  skillAccessEnabled,
  onEnableSkillAccess,
}: {
  agentId?: Id<'agents'>
  skillAccessEnabled: boolean
  onEnableSkillAccess?: () => void
}) {
  return (
    <AgentFileAccess
      agentId={agentId}
      className='flex min-h-0 min-w-0 flex-1 flex-col overflow-hidden'
    >
      {(id) => (
        <>
          {!skillAccessEnabled && (
            <SettingsAlert
              variant='warning'
              action={onEnableSkillAccess && (
                <SettingsAlert.Action
                  aria-label='Enable Skills'
                  onClick={onEnableSkillAccess}
                >
                  Enable
                </SettingsAlert.Action>
              )}
            >
              Skills are disabled.
            </SettingsAlert>
          )}
          <SkillLibrary agentId={id} />
        </>
      )}
    </AgentFileAccess>
  )
}
