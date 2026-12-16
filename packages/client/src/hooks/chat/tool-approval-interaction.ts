import type { ApprovalAction } from '@/lib/chat/tool-approval-policy'
import type { KeyboardEvent, RefObject } from 'react'
import { useCallback, useLayoutEffect, useRef, useState } from 'react'

type ApprovalInteractionOptions = {
  actions: ApprovalAction[]
  selectAction: (action: ApprovalAction) => void
  focusOnOpen: boolean
  restoreFocusRef?: RefObject<{ focus(options?: FocusOptions): void } | null>
}

export function useApprovalInteraction({
  actions,
  selectAction,
  focusOnOpen,
  restoreFocusRef,
}: ApprovalInteractionOptions) {
  const rootRef = useRef<HTMLDivElement>(null)
  const actionsRef = useRef<HTMLDivElement>(null)
  const [selection, setSelectedAction] = useState('')
  const selected = actions.find((action) => action.id === selection) ?? actions[0] // prettier-ignore

  const restoreFocus = useCallback(() => {
    if (document.activeElement === document.body) {
      restoreFocusRef?.current?.focus({ preventScroll: true })
    }
  }, [restoreFocusRef])

  useLayoutEffect(() => {
    const frame = requestAnimationFrame(() => {
      const active = document.activeElement
      const focusUnclaimed = active === document.body || active?.closest('[inert]')
      if (focusOnOpen || focusUnclaimed) {
        actionsRef.current?.focus({ preventScroll: true })
      }
    })
    return () => cancelAnimationFrame(frame)
  }, [focusOnOpen])

  useLayoutEffect(() => {
    const root = rootRef.current
    return () => {
      if (root?.contains(document.activeElement)) {
        requestAnimationFrame(restoreFocus)
      }
    }
  }, [restoreFocus])

  function handleActionKey(event: KeyboardEvent<HTMLDivElement>) {
    if (isComposing(event) || (event.key === 'Escape' && event.repeat)) {
      event.stopPropagation()
      return
    }

    const action = findKeyboardAction(event, actions, selected)
    if (!action) return

    event.preventDefault()
    event.stopPropagation()
    if (!event.repeat) selectAction(action)
  }

  function handlePickerKey(event: KeyboardEvent<HTMLDivElement>) {
    if (event.key !== 'Tab' || event.defaultPrevented) return
    const root = rootRef.current
    if (!root || !(event.target instanceof HTMLElement)) return
    if (!root.contains(event.target)) return

    const focusable = [
      actionsRef.current,
      actionsRef.current?.querySelector<HTMLElement>('[data-slot="popover-trigger"]'),
      root.querySelector<HTMLElement>(
        '[data-slot="approval-note"] [contenteditable="true"]',
      ),
    ].filter((element): element is HTMLElement => Boolean(element))
    if (!focusable.length) return

    let index = focusable.indexOf(event.target)
    if (index < 0 && actionsRef.current?.contains(event.target)) index = 0
    const direction = event.shiftKey ? -1 : 1
    const next = index < 0
      ? (event.shiftKey ? focusable.length - 1 : 0)
      : (index + direction + focusable.length) % focusable.length
    event.preventDefault()
    focusable[next]?.focus({ preventScroll: true })
  }

  function handleNoteKey(event: KeyboardEvent<HTMLDivElement>) {
    if (isComposing(event)) {
      if (event.key === 'Escape') event.stopPropagation()
      return
    }

    if (event.key === 'Tab') {
      // Skip editor indentation while preserving native focus traversal.
      event.stopPropagation()
    } else if (event.key === 'Escape') {
      event.preventDefault()
      event.stopPropagation()
      actionsRef.current?.focus({ preventScroll: true })
    } else if (event.key === 'Enter' && (event.ctrlKey || event.metaKey)) {
      event.preventDefault()
      event.stopPropagation()
      if (selected && !event.repeat) selectAction(selected)
    }
  }

  return {
    rootRef,
    actionsRef,
    selectedAction: selected?.id ?? '',
    setSelectedAction,
    handlePickerKey,
    handleActionKey,
    handleNoteKey,
  }
}

function isComposing(event: KeyboardEvent) {
  return event.nativeEvent.isComposing || event.keyCode === 229
}

function findKeyboardAction(
  event: KeyboardEvent,
  actions: ApprovalAction[],
  selected: ApprovalAction | undefined,
) {
  if (event.key === 'Enter') return selected
  if (event.altKey || event.ctrlKey || event.metaKey) return
  const key = event.key.toLowerCase()
  return actions.find((action) => action.shortcut === key)
}
