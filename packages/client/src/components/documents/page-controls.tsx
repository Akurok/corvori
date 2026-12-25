import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import { useAvatarThumbnail } from '@/hooks/chat/avatars'
import { toast, toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import { useMutation } from 'convex/react'
import type { Details, Page } from './types'

function Avatar({ person }: { person: Details['people'][number] }) {
  const src = useAvatarThumbnail(person.avatarId)
  return src
    ? (
      <img
        className='size-8 rounded-full object-cover'
        title={person.name}
        src={src}
        alt={person.name}
      />
    )
    : (
      <span
        title={person.name}
        className='bg-m3-secondary-container grid size-8 place-items-center rounded-full border'
      >
        {person.name.slice(0, 1)}
      </span>
    )
}

export function Sharing({ data, current }: { data: Details; current: Page }) {
  const documentId = current._id
  const invite = useMutation(api.documents.invite)
  const remove = useMutation(api.documents.removeMember)

  async function share(revoke: boolean) {
    try {
      const token = await invite({ documentId, revoke })
      if (token) {
        await navigator.clipboard.writeText(location.origin + '/documents?join=' + token)
      }
      toast.success(token ? 'Invitation copied' : 'Invitation revoked')
    } catch (error) {
      toastError(error, 'Could not change invitation')
    }
  }

  return (
    <>
      <div className='hidden -space-x-2 sm:flex'>
        {data.people.slice(0, 3).map(person => (
          <Avatar key={person.userId} person={person} />
        ))}
      </div>
      <Popover>
        <Popover.Trigger render={<RippleButton variant='input' size='sm' />}>
          Share
        </Popover.Trigger>
        <Popover.Content align='end' className='w-72 gap-3 p-4'>
          <strong>People with access</strong>
          {data.people.map(person => (
            <div key={person.userId} className='flex items-center gap-2'>
              <Avatar person={person} />
              <span className='flex-1'>{person.name}</span>
              {person.userId === current.ownerId ? 'Owner' : current.owned
                ? (
                  <button
                    onClick={() =>
                      void remove({ documentId, userId: person.userId })
                        .catch(error => toastError(error, 'Could not revoke access'))}
                  >
                    Remove
                  </button>
                )
                : 'Editor'}
            </div>
          ))}
          {current.owned && (
            <>
              <p className='text-muted-foreground text-sm'>
                Editors can change this page and its children. Membership changes start a
                fresh agent conversation.
              </p>
              <RippleButton onClick={() => void share(false)}>
                Copy new invite link
              </RippleButton>
              <RippleButton variant='stealth' onClick={() => void share(true)}>
                Revoke link
              </RippleButton>
            </>
          )}
        </Popover.Content>
      </Popover>
    </>
  )
}
