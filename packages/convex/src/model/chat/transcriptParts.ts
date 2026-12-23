import { browserOrigin } from '@cv/core/browser'
import { serializedSize } from '@cv/core/utils/size'
import { transcriptExecPart } from '@cv/core/workspace/exec'

import type { Doc } from '../../_generated/dataModel'
import { isCompletedMemoryUpdate } from '../stream/toolOutput'

export type TranscriptSegment = Pick<Doc<'messageContents'>, 'parts' | 'memorySnapshots'>

/** Serialized size of an empty parts array (`[]`). */
export const EMPTY_TRANSCRIPT_PARTS_SIZE = 2

/** Prepares client-facing parts while preserving their stored indices. */
export function transcriptParts({
  parts,
  memorySnapshots,
}: TranscriptSegment): unknown[] {
  const previous = memorySnapshots
    && new Map(memorySnapshots.map(({ callId, text }) => [callId, text]))
  return parts.map((part) => {
    if (previous && isCompletedMemoryUpdate(part)) {
      const previousMemoryText = previous.get(part.toolCallId)
      if (previousMemoryText !== undefined) {
        return { ...part, previousMemoryText }
      }
    }
    if (isSnapshottedFileLink(part)) {
      const { snapshot: _snapshot, ...rest } = part
      return rest
    }
    if (isSnapshottedPlanLink(part)) {
      // Keep the status for the client, drop the plan content
      return { ...part, snapshot: { status: part.snapshot.status } }
    }
    if (
      part && typeof part === 'object' && 'type' in part && part.type === 'tool-browser'
    ) {
      const raw = part as { input?: { action?: string }; output?: unknown }
      return {
        ...part,
        input: { action: raw.input?.action, url: browserOrigin(raw.input) },
        output: undefined,
      }
    }
    return transcriptExecPart(part)
  })
}

/** Measures the serialized transcript byte size of a segment's projected parts. */
export function transcriptSegmentSize(segment: TranscriptSegment): number {
  return serializedSize(transcriptParts(segment))
}

function isSnapshottedFileLink(
  part: unknown,
): part is { type: 'file-link'; snapshot?: unknown } {
  return (
    typeof part === 'object'
    && part !== null
    && (part as { type?: unknown }).type === 'file-link'
    && 'snapshot' in part
  )
}

function isSnapshottedPlanLink(
  part: unknown,
): part is { type: 'plan-link'; snapshot: { status: string } } {
  if (
    typeof part !== 'object'
    || part === null
    || (part as { type?: unknown }).type !== 'plan-link'
  ) {
    return false
  }
  const snapshot = (part as { snapshot?: unknown }).snapshot
  return typeof snapshot === 'object' && snapshot !== null
}
