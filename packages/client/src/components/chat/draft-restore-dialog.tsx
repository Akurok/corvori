import { ConfirmDialog } from '@/components/ui'
import { useAccountId } from '@/hooks/account-scope'
import {
  draftRestoreFor,
  usePendingDraftRestore,
} from '@/lib/chat/draft-restore'
import { useDeferredValue, useState } from 'react'

/** Asks before an editor recovers an unsaved draft. */
export function DraftRestoreDialog() {
  const userId = useAccountId()
  const draftRestore = draftRestoreFor(userId)
  const pending = usePendingDraftRestore(userId)
  // Let the editor mark background content aria-hidden before this portal mounts.
  const ready = useDeferredValue(!!pending, false)

  const [label, setLabel] = useState('')
  if (pending && pending.label !== label) setLabel(pending.label)

  return (
    <ConfirmDialog
      open={ready && !!pending}
      onOpenChange={(open) => {
        if (!open && pending) draftRestore.dismiss(pending)
      }}
      title="Restore unsaved changes?"
      description={`Unsaved changes to ${label} were recovered. Discarding them cannot be undone.`}
      confirmText="Restore"
      cancelText="Discard"
      onConfirm={() => pending && draftRestore.restore(pending)}
      onCancel={() => pending && draftRestore.discard(pending)}
      // Above every editor, including a fullscreen one
      layer={60}
    />
  )
}
