/**
 * Asks the browser to confirm before unloading while work needs protection.
 *
 * @returns {() => void} Removes the guard.
 */
export function installCloseGuard(): () => void {
  const guard = (event: BeforeUnloadEvent) => {
    event.preventDefault()
  }

  window.addEventListener('beforeunload', guard)

  return () => window.removeEventListener('beforeunload', guard)
}
