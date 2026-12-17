import { useCallback, useLayoutEffect, useRef, useState } from 'react'

function initialPosition() {
  return { top: 0, interacted: false, revealed: false }
}

/** Lives outside the popup so the mobile sheet and desktop popover can share it. */
export function usePickerListState() {
  const [query, setQuery] = useState('')
  const position = useRef(initialPosition())
  const getPosition = useCallback(() => position.current, [])
  const updatePosition = useCallback(
    (patch: Partial<ReturnType<typeof initialPosition>>) => {
      position.current = { ...position.current, ...patch }
    },
    [],
  )
  return {
    query,
    setQuery,
    getPosition,
    updatePosition,
    reset() {
      setQuery('')
      position.current = initialPosition()
    },
  }
}

export type PickerListState = ReturnType<typeof usePickerListState>

type ListPositionOptions = {
  state: PickerListState
  visible: boolean
  loading: boolean
  selectionReady: boolean
}

export function usePickerListPosition({
  state,
  visible,
  loading,
  selectionReady,
}: ListPositionOptions) {
  const listRef = useRef<HTMLDivElement>(null)
  const restored = useRef<HTMLDivElement>(null)
  const { getPosition, updatePosition } = state

  useLayoutEffect(() => {
    const list = listRef.current
    if (!list || !visible || loading) return
    const saved = getPosition()
    if (restored.current !== list) {
      list.scrollTop = saved.top
      restored.current = list
    }
    if (selectionReady && !saved.revealed && !saved.interacted) revealSelection(list)
    updatePosition({ revealed: saved.revealed || selectionReady, top: list.scrollTop })
  }, [getPosition, loading, selectionReady, updatePosition, visible])

  function search(query: string) {
    state.setQuery(query)
    updatePosition({ interacted: true, top: 0 })
    if (listRef.current) listRef.current.scrollTop = 0
  }

  function saveScroll() {
    if (!visible || loading || !listRef.current) return
    const top = listRef.current.scrollTop
    if (top !== getPosition().top) updatePosition({ interacted: true, top })
  }

  return { listRef, search, saveScroll }
}

function revealSelection(list: HTMLElement) {
  const selected = list.querySelector<HTMLElement>(
    '[data-picker-choice][aria-current="true"]',
  )
  if (!selected) return
  const top = selected.offsetTop
  const bottom = top + selected.offsetHeight
  if (top < list.scrollTop) list.scrollTop = top
  else if (bottom > list.scrollTop + list.clientHeight) {
    list.scrollTop = bottom - list.clientHeight
  }
}
