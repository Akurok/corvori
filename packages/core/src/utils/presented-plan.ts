const APPROVED_PLAN_PREFIX = 'The plan was approved. Here is the approved plan:\n\n'
const APPROVED_PLAN_SUFFIX = '\n\nPlan mode is over, proceed with the implementation.'

export function formatApprovedPlan(content: string): string {
  return APPROVED_PLAN_PREFIX + content + APPROVED_PLAN_SUFFIX
}

/** Reads the markdown from a stored exit-plan tool result. */
export function readApprovedPlan(output: unknown): string | undefined {
  if (typeof output !== 'string') return
  if (!output.startsWith(APPROVED_PLAN_PREFIX)) return
  if (!output.endsWith(APPROVED_PLAN_SUFFIX)) return
  const content = output.slice(APPROVED_PLAN_PREFIX.length, -APPROVED_PLAN_SUFFIX.length)
  return content.trim() ? content : undefined
}
