import { type ApprovalHold, approvalRememberOption } from '@cv/core/approval-presentation'
import type { RememberScope } from '@cv/core/types/tools'

export type ApprovalAction = {
  id: string
  label: string
  shortcut: string
  remember?: RememberScope
  approved: boolean
  abort?: boolean
}

export function buildApprovalActions(
  enabled: boolean,
  rememberLabel: string | null,
  hold: ApprovalHold,
  onceLabel?: string,
): ApprovalAction[] {
  if (!enabled) return []

  let key = 1
  const getKey = () => String(key++)

  const items: ApprovalAction[] = [
    {
      id: 'approve',
      label: onceLabel ?? 'Allow',
      shortcut: getKey(),
      approved: true,
    },
  ]

  const remembered = approvalRememberOption(hold, rememberLabel)
  if (remembered) {
    items.push({
      id: `remember-${remembered.remember}`,
      label: remembered.label,
      shortcut: getKey(),
      approved: true,
      remember: remembered.remember,
    })
  }

  items.push({
    id: 'deny',
    label: 'Deny',
    shortcut: getKey(),
    approved: false,
  })

  items.push({
    id: 'abort',
    label: 'Abort',
    shortcut: getKey(),
    approved: false,
    abort: true,
  })

  return items
}
