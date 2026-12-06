import { AlertDialog } from '@/components/ui'
import { useDeleteMessage, useDeleteMessageAttachment, useDeleteMessageParts, useDeleteMessagesFrom, useDeleteWorkGroup, useHasNewerMessages } from '@/hooks/chat'
import { createUsableContext } from '@/hooks/context'
import { attachmentPartSelection } from '@/lib/chat/parts'
import { extractErrorMessage } from '@/lib/errors'
import { toastError } from '@/lib/notifications'
import { useState } from 'react'

import type { DeletionTarget } from './deletion-target'

const [ConfirmDeletionContext, useConfirmDeletion] = createUsableContext<
  (target: DeletionTarget) => void
>('ConfirmDeletion')
export { useConfirmDeletion }

/** Keeps confirmation and failures mounted when an optimistic update removes the row. */
export function DeleteConfirmationProvider({
  children,
}: {
  children: React.ReactNode
}) {
  const [target, setTarget] = useState<DeletionTarget | null>(null)
  return (
    <ConfirmDeletionContext value={setTarget}>
      {children}
      {target && (
        <DeleteConfirmation target={target} onClose={() => setTarget(null)} />
      )}
    </ConfirmDeletionContext>
  )
}

function DeleteConfirmation({
  target,
  onClose,
}: {
  target: DeletionTarget
  onClose: () => void
}) {
  const deleteMessage = useDeleteMessage()
  const deleteParts = useDeleteMessageParts()
  const deleteAttachment = useDeleteMessageAttachment()
  const deleteFrom = useDeleteMessagesFrom()
  const deleteWorkGroup = useDeleteWorkGroup()
  const lastId = target.kind === 'group'
    ? target.messageIds.at(-1)!
    : target.kind === 'work'
    ? target.args.selections.at(-1)!.messageId
    : target.messageId
  const hasNewer = useHasNewerMessages(lastId)
  const [pending, setPending] = useState(false)
  const [error, setError] = useState('')
  const canDeleteAll = hasNewer || target.hasLaterParts
  const title = target.kind === 'attachment'
    ? 'Delete attachment?'
    : `Delete this ${target.noun}?`

  async function remove(all: boolean) {
    const closeImmediately = target.kind === 'attachment'
    if (closeImmediately) onClose()
    else setPending(true)

    try {
      if (all) {
        await deleteFrom(target.messageId, rangeStart(target))
      } else if (target.kind === 'group') {
        await deleteMessage(target.messageId, target.messageIds.slice(1))
      } else if (target.kind === 'attachment') {
        await deleteAttachment(target.args)
      } else if (target.kind === 'block') {
        await deleteParts(target.args)
      } else if (target.kind === 'work') {
        await deleteWorkGroup(target.args)
      } else {
        await deleteMessage(target.messageId)
      }
      if (!closeImmediately) onClose()
    } catch (cause) {
      const fallback = 'Could not delete the selection.'
      if (closeImmediately) {
        toastError(cause, fallback)
        return
      }
      setError(extractErrorMessage(cause, fallback))
      setPending(false)
    }
  }

  return (
    <AlertDialog
      open
      onOpenChange={(open) => {
        if (!open && !pending) onClose()
      }}
    >
      <AlertDialog.Content
        className={canDeleteAll ? 'data-[size=default]:sm:max-w-md' : undefined}
      >
        <AlertDialog.Header>
          <AlertDialog.Title>{title}</AlertDialog.Title>
          <AlertDialog.Description>
            {target.kind === 'group'
              && `This group contains ${target.messageIds.length} messages${
                target.noteCount
                  ? `, including ${target.noteCount} ${
                    target.noteCount === 1 ? 'note' : 'notes'
                  }`
                  : ''
              }. `}
            {target.kind === 'work'
              && (target.partial
                ? 'This group includes the loaded steps. Messages left empty will also be deleted. '
                : 'Messages left empty will also be deleted. ')}
            {(target.kind === 'attachment' || target.kind === 'block')
              && target.lastContent
              && 'This is the only remaining content. Deleting it will also delete the message. '}
            {canDeleteAll
              && '"Delete all" removes this selection and everything after it through the end of this session. '}
            This action cannot be undone.
          </AlertDialog.Description>
        </AlertDialog.Header>
        {error && <p role='alert'>{error}</p>}
        <AlertDialog.Footer
          className={canDeleteAll
            ? 'grid grid-cols-2 sm:grid-cols-3'
            : 'grid grid-cols-2'}
        >
          <AlertDialog.Cancel disabled={pending}>Cancel</AlertDialog.Cancel>
          {canDeleteAll && (
            <AlertDialog.Action
              disabled={pending}
              variant='destructive'
              onClick={() => void remove(true)}
            >
              Delete all
            </AlertDialog.Action>
          )}
          <AlertDialog.Action
            className={canDeleteAll
              ? 'col-span-2 w-[calc(50%-0.25rem)] justify-self-center sm:col-span-1 sm:w-auto sm:justify-self-stretch'
              : undefined}
            disabled={pending}
            variant='destructive'
            onClick={() => void remove(false)}
          >
            Delete
          </AlertDialog.Action>
        </AlertDialog.Footer>
      </AlertDialog.Content>
    </AlertDialog>
  )
}

function rangeStart(target: DeletionTarget) {
  if (target.kind === 'message' || target.kind === 'group') return
  if (target.kind === 'work') return target.from
  if (target.kind === 'attachment') return attachmentPartSelection(target.args)
  const { addresses, expected } = target.args
  return { addresses, expected }
}
