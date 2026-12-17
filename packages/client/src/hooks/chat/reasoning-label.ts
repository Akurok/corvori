import { useTimer } from '@/hooks/timer'
import { formatDuration } from '@/lib/utils'
import type { ReasoningPart } from '@cv/convex/model/chat/types'
import { useMemo } from 'react'

export function useReasoningLabel(part: ReasoningPart) {
  const isStreaming = part.state === 'streaming'
  const elapsedMs = useTimer(isStreaming)
  const durationMs = part.duration ?? elapsedMs

  const label = useMemo(() => {
    if (isStreaming) return 'Thinking…'
    return durationMs > 0
      ? `Thought for ${formatDuration(durationMs)}`
      : 'Thought'
  }, [durationMs, isStreaming])

  return { label, isStreaming }
}

/** Formats a combined header label for one or more thoughts in a turn. */
export function useReasoningGroupLabel(parts: readonly ReasoningPart[]) {
  const isStreaming = parts.some((part) => part.state === 'streaming')
  const elapsedMs = useTimer(isStreaming)
  const recordedMs = parts.reduce((sum, part) => sum + (part.duration ?? 0), 0)
  const durationMs = recordedMs > 0 ? recordedMs : elapsedMs

  const label = useMemo(() => {
    if (isStreaming) return 'Thinking…'
    if (durationMs > 0) return `Thought for ${formatDuration(durationMs)}`
    return parts.length > 1 ? `${parts.length} thoughts` : 'Thought'
  }, [durationMs, isStreaming, parts.length])

  return { label, isStreaming }
}
