import { isPlanDraftTool } from '../tool-names'

const APPROVED_PLAN_PREFIX = 'The plan was approved. Here is the approved plan:\n\n'
const APPROVED_PLAN_SUFFIX = '\n\nPlan mode is over, proceed with the implementation.'

export type PlanPresentationPart = {
  type: 'plan-presentation'
  presentationId: string
  afterToolCallId: string
}

export type ApprovedPlanPart = {
  type: 'plan-approval'
  presentationId: string
}

export function isPlanSnapshotPart(
  part: unknown,
): part is PlanPresentationPart | ApprovedPlanPart {
  return isPlanPresentationPart(part)
    || (!!part && typeof part === 'object' && 'type' in part
      && part.type === 'plan-approval'
      && 'presentationId' in part && typeof part.presentationId === 'string')
}

export function isPlanPresentationPart(part: unknown): part is PlanPresentationPart {
  return !!part && typeof part === 'object' && 'type' in part
    && part.type === 'plan-presentation'
    && 'presentationId' in part && typeof part.presentationId === 'string'
    && 'afterToolCallId' in part && typeof part.afterToolCallId === 'string'
}

/** Carries server-authored plan parts across a provider or exec journal patch. */
export function preservePlanPresentationParts(previous: unknown[], next: unknown[]) {
  const saved = previous.filter(isPlanPresentationPart)
  const completed = previous.map(committedPlanCall).filter(call => call !== undefined)
  if (!saved.length && !completed.length) return next

  const parts = next.filter(part => !isPlanPresentationPart(part)).map(part => {
    if (!part || typeof part !== 'object' || !('toolCallId' in part)) return part
    return completed.find(call => call.toolCallId === part.toolCallId) ?? part
  })

  for (const presentation of saved) {
    let anchor = parts.length - 1
    for (let index = parts.length - 1; index >= 0; index--) {
      const part = parts[index]
      if (belongsToCall(part, presentation.afterToolCallId)) {
        anchor = index
        break
      }
    }
    parts.splice(anchor + 1, 0, presentation)
  }

  return parts
}

function belongsToCall(part: unknown, id: string) {
  return !!part && typeof part === 'object'
    && (('toolCallId' in part && part.toolCallId === id)
      || ('scriptId' in part && part.scriptId === id))
}

function committedPlanCall(part: unknown) {
  if (!part || typeof part !== 'object') return
  const value = part as {
    type?: string
    toolCallId?: string
    scriptId?: string
    state?: string
  }
  if (
    value.scriptId && value.toolCallId && value.state === 'output-available'
    && value.type?.startsWith('tool-') && isPlanDraftTool(value.type.slice(5))
  ) return value
}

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
