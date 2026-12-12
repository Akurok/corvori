import { ContextMenu } from '@/components/ui'
import { PencilIcon } from '@/components/ui/icons'
import { useActiveSession, useUserProfile } from '@/hooks/chat'
import { canMutateMessage, type MessageRecord } from '@/lib/chat'
import { type MessageRow, segmentGroupsFor } from '@/lib/chat/rows'
import type { UIMessage } from 'ai'
import type { ReactElement } from 'react'

import { useMessageHighlightMenu, useMessageHighlightRef } from '../message-highlight-context'
import { useConfirmDeletion } from './delete-confirmations'
import { resolveDeletionTarget } from './deletion-target'
import { MESSAGE_MENU_TRIGGER_CLASS } from './forward-message-menu'
import { CopyMenu, DeleteMenu } from './message-menu-items'

export type PlanMenuTarget = {
  message: UIMessage
  record?: MessageRecord
  row: Extract<MessageRow, { kind: 'plan' }>
}

type PlanMenuProps = PlanMenuTarget & {
  content?: string
  onEdit?: () => void
  allowDelete: boolean
  children: ReactElement
}

export function PlanMenu(
  { message, record, row, content, onEdit, allowDelete, children }: PlanMenuProps,
) {
  const session = useActiveSession()
  const user = useUserProfile()
  const setConfirm = useConfirmDeletion()
  const scope = { segmentIndex: row.segmentIndex, groupIndex: row.groupIndex }
  const canDelete = allowDelete && canMutateMessage(message, record, session, user)
  const { deletion } = resolveDeletionTarget({
    message,
    record,
    row,
    slices: segmentGroupsFor(message, record),
    scope,
  })
  const onOpenChange = useMessageHighlightMenu({ messageId: message.id, ...scope })
  const ref = useMessageHighlightRef({ messageId: message.id, ...scope })

  return (
    <ContextMenu onOpenChange={onOpenChange}>
      <ContextMenu.Trigger className={MESSAGE_MENU_TRIGGER_CLASS}>
        <div ref={ref} className='w-full'>{children}</div>
      </ContextMenu.Trigger>
      <ContextMenu.Content>
        {onEdit && (
          <ContextMenu.Item onSelect={onEdit}>
            <PencilIcon />Edit Plan
          </ContextMenu.Item>
        )}
        <CopyMenu blockText={content} hasSelection={false} />
        {canDelete && deletion?.kind === 'block' && (
          <DeleteMenu deletion={deletion} onDelete={setConfirm} />
        )}
      </ContextMenu.Content>
    </ContextMenu>
  )
}
