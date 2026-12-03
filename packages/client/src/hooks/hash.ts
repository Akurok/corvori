import { useCallback } from 'react'
import { useLocation } from 'wouter'
import { useLocationProperty } from 'wouter/use-browser-location'

function currentHash() {
  const hash = location.hash.slice(1)
  try {
    return decodeURIComponent(hash)
  } catch {
    return hash
  }
}

export function useHash() {
  const hash = useLocationProperty(currentHash, () => '')
  const [, navigate] = useLocation()
  const setHash = useCallback(
    (value: string) =>
      navigate(
        location.pathname + location.search + '#' + encodeURIComponent(value),
      ),
    [navigate],
  )
  return [hash, setHash] as const
}
