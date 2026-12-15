import { APPROVAL_ACTION_LABELS } from '@cv/core/approval-presentation'

export type ApprovalAction = {
  id: string
  label: string
  shortcut: string
  approved: boolean
  abort?: boolean
}

export function buildApprovalActions(
  enabled: boolean,
  canStop = true,
): ApprovalAction[] {
  if (!enabled) return []

  const items: ApprovalAction[] = [
    {
      id: 'approve',
      label: 'Allow',
      shortcut: '1',
      approved: true,
    },
    {
      id: 'deny',
      label: APPROVAL_ACTION_LABELS.decline,
      shortcut: '2',
      approved: false,
    },
  ]

  if (canStop) {
    items.push({
      id: 'abort',
      label: APPROVAL_ACTION_LABELS.stop,
      shortcut: '3',
      approved: false,
      abort: true,
    })
  }

  return items
}
