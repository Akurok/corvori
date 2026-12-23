import { UserIcon } from '@/components/ui/icons'
import type { SessionMember } from '@/lib/chat'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { BrowserAccess } from '@cv/core/browser'
import { capitalize } from '@cv/core/utils/strings'
import { useMutation } from 'convex/react'

import { ParticipantRow } from './participant-row'

interface SessionMemberItemProps {
  member: SessionMember
  canRemove: boolean
  canEdit: boolean
  onRemove: () => void
}

export function SessionMemberItem({
  member,
  canRemove,
  canEdit,
  onRemove,
}: SessionMemberItemProps) {
  const change = useMutation(api.sessions.setBrowserAccess)
  const { membership } = member
  const sender = { type: 'user' as const, id: membership.userId }
  return (
    <div className='w-full'>
      <ParticipantRow
        name={member.name}
        avatarId={member.avatarId}
        editSender={canEdit ? sender : undefined}
        onRemove={canRemove ? onRemove : undefined}
        fallbackIcon={<UserIcon className='size-full' />}
        badge={
          <span className='text-muted-foreground shrink-0 text-xs'>
            {capitalize(membership.role)}
          </span>
        }
      />
      {canRemove && member.browserAdmin === false && (
        <label className='text-muted-foreground flex items-center justify-between gap-2 pr-4 pl-12 text-xs'>
          Browser
          <select
            className='bg-background text-foreground rounded-md p-1'
            aria-label={'Browser access for ' + member.name}
            value={membership.browserAccess ?? 'none'}
            onChange={event =>
              void change({
                sessionId: membership.sessionId,
                userId: membership.userId,
                access: event.target.value as BrowserAccess,
              }).catch(toastError)}
          >
            <option value='none'>No access</option>
            <option value='view'>View</option>
            <option value='control'>Control</option>
          </select>
        </label>
      )}
    </div>
  )
}
