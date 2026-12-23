import { messageFileKey } from './attachments'
import { isPlanPresentationPart } from './utils/presented-plan'

/** Identifies a displayed part across transcript projection and tool finalization. */
export function transcriptPartKey(part: unknown): string {
  const file = messageFileKey(part)
  if (file !== undefined) return file
  if (isPlanPresentationPart(part)) return `plan:${part.presentationId}`
  if (!part || typeof part !== 'object') return JSON.stringify(part) ?? ''
  const { type, toolCallId, text, path, jobId, sessionId } = part as Record<
    string,
    unknown
  >
  return JSON.stringify([type, toolCallId, text, path, jobId, sessionId])
}

/** Whether a surviving part keeps a transcript message nonempty. */
export function isMessageContent(part: unknown): boolean {
  if (typeof part !== 'object' || part === null) return true
  const { type, text } = part as Record<string, unknown>
  if (type === 'step-start') return false
  if (type === 'text' || type === 'reasoning') {
    return typeof text === 'string' && Boolean(text.trim())
  }
  return true
}

type PartAddress = { segmentIndex: number; partIndex: number }
type Segment = { segmentIndex: number; parts: unknown[] }
type ExpectedSelection = { version: number; partCount: number; keys: string[] }

/** Checks the selected occurrences before applying a saved menu action. */
export function matchesPartSelection(
  version: number,
  segments: Segment[],
  addresses: PartAddress[],
  expected: ExpectedSelection,
) {
  const segment = segments.find(
    (row) => row.segmentIndex === addresses[0]?.segmentIndex,
  )
  if (!segment || version !== expected.version) {
    return false
  }
  if (
    segment.parts.length !== expected.partCount
    || addresses.length !== expected.keys.length
  ) {
    return false
  }
  return addresses.every(
    ({ segmentIndex, partIndex }, i) =>
      segmentIndex === segment.segmentIndex
      && Number.isSafeInteger(partIndex)
      && partIndex >= 0
      && partIndex < segment.parts.length
      && transcriptPartKey(segment.parts[partIndex]) === expected.keys[i],
  )
}

/** Selects explicit occurrences or an inclusive suffix in segment order. */
export function partRemovalFilter(
  addresses: PartAddress[],
  from?: PartAddress,
) {
  const selected = new Set(
    addresses.map(
      ({ segmentIndex, partIndex }) => `${segmentIndex}:${partIndex}`,
    ),
  )
  return (segmentIndex: number, partIndex: number) => {
    if (
      from
      && (segmentIndex > from.segmentIndex
        || (segmentIndex === from.segmentIndex && partIndex >= from.partIndex))
    ) {
      return true
    }
    return selected.has(`${segmentIndex}:${partIndex}`)
  }
}
