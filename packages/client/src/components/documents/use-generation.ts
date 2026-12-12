import { useSmoothedText } from '@/hooks/chat/smoothed-text'
import { rememberRewordPrompt } from '@/lib/chat/reword-store'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import type { WritingAnchor, WritingResult } from '@cv/core/document-writing'
import { generateId } from '@cv/core/utils/id'
import { useAction, useQuery } from 'convex/react'
import { useEffect, useRef, useState } from 'react'
import type { PageId } from './types'
import type { Request } from './writing-preview'
import type { WritingPreferences } from './writing-settings'

export type GenerationProps = {
  documentId: PageId
  request: Request
  writing: WritingPreferences
  prepare: () => number | undefined
}

// In-memory per tab. Keep only the latest window per account, page and connection.
const anchors = new Map<string, WritingAnchor>()

export function useGeneration(
  { documentId, request, writing, prepare }: GenerationProps,
) {
  const write = useAction(api.actions.documents.generate)
  const [job, setJob] = useState<{ key: string; prompt: string }>()
  const [result, setResult] = useState<WritingResult>()
  const started = useRef<string>(undefined)
  const active = useRef(false)
  const partial = useQuery(api.documents.partial,
    job ? { documentId, key: job.key } : 'skip')
  const { modelId, effort, context } = writing.settings
  const operation = request.continuation
    ? 'continue'
    : request.selection
    ? 'reword'
    : 'insert'
  const scope = JSON.stringify([writing.user, documentId, modelId])

  useEffect(() => {
    active.current = true
    return () => {
      active.current = false
    }
  }, [])

  useEffect(() => {
    if (!job || started.current === job.key) return
    const { key, prompt } = job
    async function run() {
      try {
        const revision = prepare()
        if (revision === undefined) return
        started.current = key
        const value = await write({
          documentId,
          key,
          operation,
          prompt,
          modelId,
          effort,
          revision,
          selection: request.selection,
          ...request.positions(),
          before: context.before,
          after: context.after,
          anchor: anchors.get(scope),
        })
        if (!active.current) return
        request.target.range()
        if (value.anchor) anchors.set(scope, value.anchor)
        else anchors.delete(scope)
        writing.record(value.report)
        setResult(value)
      } catch (error) {
        if (active.current) toastError(error, 'Generation failed')
      }
      if (active.current) setJob(undefined)
    }
    void run()
  })

  function generate(prompt: string) {
    if (!modelId || job) return
    rememberRewordPrompt(writing.user, prompt)
    setResult(undefined)
    setJob({ key: generateId(), prompt })
  }
  // Keep revealing after completion, even if the provider sent a single batch.
  // Apply selection spacing afterwards so a trailing space never breaks the prefix.
  const incoming = result?.text ?? partial ?? ''
  const prose = request.selection ? incoming.trim() : incoming
  const visible = useSmoothedText(result?.correction ? '' : prose, !!job)
  const text = request.format(result?.correction ? prose : visible.text)
  return {
    result,
    preview: request.format(result?.text ?? ''),
    display: {
      text,
      reveals: visible.reveals,
      offset: request.selection ? text.trimStart().length - text.length : 0,
    },
    pending: !!job,
    generate,
    edit: () => setResult(undefined),
    correct: (text: string) =>
      result && setResult({ ...result, text, correction: false }),
  }
}
