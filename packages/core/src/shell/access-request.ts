export function requestsHostShell(input: unknown) {
  return (input as { escalate?: unknown } | null)?.escalate === true
}
