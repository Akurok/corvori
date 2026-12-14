import { ContextMenu } from '@/components/ui/context-menu'
import { PencilIcon } from '@/components/ui/icons'
import { useActiveSession, useUserProfile } from '@/hooks/chat'
import { canMutateMessage, type MessageRecord } from '@/lib/chat'
import { type MessageRow, segmentGroupsFor } from '@/lib/chat/rows'
import type { UIMessage } from 'ai'
import { type ReactElement, useCallback, useMemo } from 'react'

import { useMessageHighlightRef } from '../message-highlight-context'
import { useConfirmDeletion } from './delete-confirmations'
import { resolveDeletionTarget } from './deletion-target'
import { MESSAGE_MENU_TRIGGER_CLASS } from './forward-message-menu'
import { CopyMenu, DeleteMenu } from './message-menu-items'
import { useMenuHighlight } from './use-menu-highlight'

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
  const scope = useMemo(
    () => ({ segmentIndex: row.segmentIndex, groupIndex: row.groupIndex }),
    [row.segmentIndex, row.groupIndex],
  )
  const canDelete = allowDelete && canMutateMessage(message, record, session, user)
  const { deletion, wholeMessage } = useMemo(
    () =>
      resolveDeletionTarget({
        message,
        record,
        row,
        slices: segmentGroupsFor(message, record),
        scope,
      }),
    [message, record, row, scope],
  )
  const blockHighlight = useMemo(
    () => ({ messageId: message.id, ...scope }),
    [message.id, scope],
  )
  const { onOpenChange, preview } = useMenuHighlight(blockHighlight)
  const previewWholeMessage = useCallback(
    (active: boolean, source?: unknown) =>
      preview(wholeMessage?.highlight, active, source),
    [preview, wholeMessage?.highlight],
  )
  const ref = useMessageHighlightRef(blockHighlight)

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
        {canDelete && deletion && (
          <DeleteMenu
            deletion={deletion}
            wholeMessage={wholeMessage?.deletion}
            onDelete={setConfirm}
            onPreviewMessage={previewWholeMessage}
          />
        )}
      </ContextMenu.Content>
    </ContextMenu>
  )
}
