export function requestsHostShell(input: unknown) {
  return (input as { sandbox?: unknown } | null)?.sandbox === false
}
