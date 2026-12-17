import { normalizeBrowserUrl } from '@/lib/auth/site-url'
import type { SourceMessagePart } from '@/lib/chat/combine'
import { readTextPreview } from '@/lib/text-file-preview'
import { api } from '@cv/convex/_generated/api'
import type { Id } from '@cv/convex/_generated/dataModel'
import { decodeMcpOutput } from '@cv/core/types/mcp-result-decode'
import type { ToolUIPart } from 'ai'
import { useQuery } from 'convex/react'
import { useEffect, useMemo, useState } from 'react'

type LoadedToolOutput = {
  reference: string
  value?: unknown
  error?: string
}

/** Loads stored output on demand, fencing stale responses against the current reference. */
export function useToolOutput(
  part: ToolUIPart,
  messageId: string,
  { autoLoad = false } = {},
) {
  const outputRef = (part as { outputRef?: string }).outputRef
  const sourceMessageId = (part as SourceMessagePart).sourceMessageId ?? messageId // prettier-ignore
  const [attempt, setAttempt] = useState(0)
  const [requested, setRequested] = useState<string>()
  const [loaded, setLoaded] = useState<LoadedToolOutput>()
  const result = loaded?.reference === outputRef ? loaded : undefined
  const active = !!outputRef && (autoLoad || requested === outputRef)

  const storageUrl = useQuery(
    api.chat.getToolOutputUrl,
    active
      ? {
        messageId: sourceMessageId as Id<'messages'>,
        toolCallId: part.toolCallId,
      }
      : 'skip',
  )
  const url = storageUrl ? normalizeBrowserUrl(storageUrl) : storageUrl

  useEffect(() => {
    if (!active || !url || !outputRef || result) return

    const controller = new AbortController()
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(30_000)]) // prettier-ignore

    void loadOutput(url, signal).then(
      (value) => {
        if (!signal.aborted) setLoaded({ reference: outputRef, value })
      },
      () => {
        if (!controller.signal.aborted) {
          setLoaded({
            reference: outputRef,
            error: 'Could not load the full output. Try again.',
          })
        }
      },
    )

    return () => controller.abort()
  }, [active, url, outputRef, attempt, result])

  const stored = result?.value === undefined ? part.output : result.value
  const output = useMemo(
    () => (typeof stored === 'string' ? decodeMcpOutput(stored) : stored),
    [stored],
  )

  return {
    output,
    hasStoredOutput: Boolean(outputRef),
    truncated: Boolean(outputRef) && result?.value === undefined,
    loadingFull: active && !result && url !== null,
    loadError: result?.error
      ?? (active && url === null ? 'Full output is unavailable.' : undefined),
    loadFull: () => {
      setLoaded(undefined)
      setRequested(outputRef)
      setAttempt((value) => value + 1)
    },
  }
}

async function loadOutput(url: string, signal: AbortSignal) {
  const preview = await readTextPreview(url, signal, 64 * 1024 * 1024)
  if (preview.truncated) {
    throw new Error('Full output exceeds download capacity')
  }
  return JSON.parse(preview.text) as unknown
}
