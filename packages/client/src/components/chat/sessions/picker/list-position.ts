import { useCallback, useRef, useState } from 'react'

export type PickerScrollPosition = {
  top: number
  interacted: boolean
  revealed: boolean
}

function initialPosition(): PickerScrollPosition {
  return { top: 0, interacted: false, revealed: false }
}

/** Lives outside the popup so the mobile sheet and desktop popover can share it. */
export function usePickerListState() {
  const [query, setQuery] = useState('')
  const [resetVersion, setResetVersion] = useState(0)
  const position = useRef(initialPosition())
  const getPosition = useCallback(() => position.current, [])
  const updatePosition = useCallback(
    (patch: Partial<PickerScrollPosition>) => {
      position.current = { ...position.current, ...patch }
    },
    [],
  )
  const reset = useCallback(() => {
    setQuery('')
    position.current = initialPosition()
    setResetVersion((version) => version + 1)
  }, [])
  return {
    query,
    resetVersion,
    setQuery,
    getPosition,
    updatePosition,
    reset,
  }
}

export type PickerListState = ReturnType<typeof usePickerListState>
