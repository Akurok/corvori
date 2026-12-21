export function requestsHostShell(input: unknown) {
  if (!input || typeof input !== 'object') return false
  // Pending approvals recorded before the rename still carry the old flag.
  if ('sandbox' in input) return input.sandbox === false
  return 'escalate' in input && input.escalate === true
}
