import { ModelPicker } from '@/components/chat/models/model-picker'
import { ReasoningPicker } from '@/components/chat/models/reasoning-picker'
import { SparklesIcon, XIcon } from '@/components/ui/icons'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import { Textarea } from '@/components/ui/textarea'
import { useAccountId } from '@/hooks/account-scope'
import { normalizeReasoningEffort, useActiveModelSettings } from '@/hooks/chat/model-settings'
import { useModels } from '@/hooks/chat/models'
import { useMathMode } from '@/hooks/chat/resolved-settings'
import { useActiveSession } from '@/hooks/chat/session'
import { useTimeoutState } from '@/hooks/timeout'
import { readRewordSettings, rememberRewordPrompt, rememberRewordSettings, type RewordSettings } from '@/lib/chat/reword-store'
import { writeClipboardText } from '@/lib/clipboard'
import { toastError } from '@/lib/notifications'
import { api } from '@cv/convex/_generated/api'
import { MAX_PROMPT_CONTENT_CHARS } from '@cv/core/limits'
import { DEFAULT_REWORD_CONTEXT } from '@cv/core/reword'
import { useAction, useMutation } from 'convex/react'
import { useEffect, useId, useMemo, useRef, useState } from 'react'

import { useMessageHighlight, useMessageHighlightMenu } from '../message-highlight-context'
import { useMessageList } from '../message-list/message-list-context'
import { RewordContextControls } from './context-controls'
import { RewordPromptPicker } from './prompt-picker'
import { startRewordFeedback } from './replacement-feedback'
import type { RewordSelection } from './selection'

type RewordPopoverProps = {
  target: RewordSelection
  onClose: () => void
}

const REWORD_POPOVER_ROOM = 420

/** Reserves room below the anchor so changes in popup height don't move it. */
function getRewordAnchorRect(rect: DOMRect) {
  const viewport = window.visualViewport
  const top = viewport?.offsetTop ?? 0
  const bottom = top + (viewport?.height ?? window.innerHeight)
  const y = Math.max(top + 8, Math.min(rect.bottom, bottom - REWORD_POPOVER_ROOM))
  return new DOMRect(rect.x, y, rect.width)
}

export function RewordPopover({ target, onClose }: RewordPopoverProps) {
  const session = useActiveSession()
  if (!session) return null
  return <RewordForm target={target} onClose={onClose} sessionId={session._id} />
}

function useRewordSettings(sessionId: string) {
  const userId = useAccountId()
  const active = useActiveModelSettings()
  const session = useActiveSession()
  const { models } = useModels()
  const defaultModel = active.model ?? session?.model
  const canPickModel = active.editable && !active.modelOverridden
  const canPickEffort = active.editable && !active.reasoningOverridden
  const [saved, setSaved] = useState(() => readRewordSettings(userId, sessionId))
  const modelId = (canPickModel ? saved?.modelId : undefined) || defaultModel?.id || ''
  const model = modelId === defaultModel?.id
    ? defaultModel
    : models.find((candidate) => candidate.id === modelId)
  const effort = normalizeReasoningEffort(
    canPickEffort && saved?.modelId === modelId ? saved?.effort : active.reasoningEffort,
    model?.reasoning,
  )
  const context = saved?.context ?? DEFAULT_REWORD_CONTEXT

  useEffect(() => {
    if (!saved && modelId) {
      rememberRewordSettings(userId, sessionId, { modelId, effort, context })
    }
  }, [saved, modelId, effort, context, sessionId, userId])

  function update(patch: Partial<RewordSettings>, commit = true) {
    const next = { modelId, effort, context, ...patch }
    setSaved(next)
    if (commit) rememberRewordSettings(userId, sessionId, next)
  }

  function pickModel(next: string) {
    const candidate = models.find(({ id }) => id === next)
    update({
      modelId: next,
      effort: normalizeReasoningEffort(effort, candidate?.reasoning),
    })
  }

  return {
    modelId,
    model,
    effort,
    context,
    canPickModel,
    canPickEffort,
    pickModel,
    update,
  }
}

function RewordForm(
  { target, onClose, sessionId }: RewordPopoverProps & { sessionId: string },
) {
  const userId = useAccountId()
  const settings = useRewordSettings(sessionId)
  const generate = useAction(api.actions.messages.reword)
  const edit = useMutation(api.chat.editMessagePart)
  const math = useMathMode()
  const list = useMessageList()
  const setHighlight = useMessageHighlight()?.setTarget
  const inputRef = useRef<HTMLTextAreaElement>(null)
  const bodyRef = useRef<HTMLDivElement>(null)
  const previewRef = useRef<HTMLDivElement>(null)
  const replacement = useRef<{ cancel?: () => void }>(undefined)
  const promptId = useId()
  const [prompt, setPrompt] = useState('')
  const [preview, setPreview] = useState('')
  const [pending, setPending] = useState<'generate' | 'replace'>()
  const anchor = useMemo(() => ({
    getBoundingClientRect: () => getRewordAnchorRect(target.rect),
  }), [target.rect])
  const textHighlight = useMemo(() => ({ range: target.range }), [target.range])
  const setHighlightOpen = useMessageHighlightMenu(textHighlight)

  useEffect(() => setHighlightOpen(true), [setHighlightOpen])
  useEffect(() => () => {
    replacement.current?.cancel?.()
    replacement.current = undefined
  }, [])

  useEffect(() => {
    const body = bodyRef.current
    const output = previewRef.current
    if (!preview || !body || !output) return
    const outer = body.getBoundingClientRect()
    const inner = output.getBoundingClientRect()
    // Reveal the preview by scrolling within the popover only.
    body.scrollTop += Math.max(0,
      Math.min(inner.top - outer.top, inner.bottom - outer.bottom))
  }, [preview])

  async function submit() {
    if (pending || !settings.modelId) return
    rememberRewordPrompt(userId, prompt)
    setPending('generate')
    setPreview('')
    try {
      setPreview(await generate({
        messageId: target.messageId,
        version: target.version,
        part: target.part,
        selection: target.selection,
        prompt,
        modelId: settings.modelId,
        effort: settings.effort,
        context: settings.context,
      }))
    } catch (error) {
      toastError(error, 'Could not reword the selection')
    } finally {
      setPending(undefined)
    }
  }

  async function replace() {
    if (!preview || pending) return
    const operation: { cancel?: () => void } = {}
    replacement.current = operation
    setPending('replace')
    try {
      if (target.draft) {
        const { hasInterpolation, parse } = await import('@cv/core/interpreter/parse')
        if (
          hasInterpolation(preview)
          && parse(preview).some(segment => segment.type !== 'literal')
        ) {
          throw new Error('Rewrites cannot contain message scripts')
        }
        target.draft.replace(preview)
        onClose()
        return
      }
      const { replaceRewordSelection } = await import('./replace')
      if (replacement.current !== operation) return
      const text = replaceRewordSelection(target, preview, math)
      if (!text) {
        toastError(undefined,
          'Could not locate the selection. You can still copy the rewrite.')
        return
      }
      const feedback = startRewordFeedback(target, preview, list)
      operation.cancel = feedback.cancel
      await edit({
        messageId: target.messageId,
        ...target.part,
        text,
        rewriteSource: { version: target.version, text: target.original },
      })
      if (replacement.current !== operation) return
      const range = await feedback.finish()
      if (replacement.current !== operation) return
      if (range) setHighlight?.({ range, dismissOnClick: true })
      onClose()
    } catch (error) {
      toastError(error, 'Could not replace the selection')
    } finally {
      operation.cancel?.()
      if (replacement.current === operation) {
        replacement.current = undefined
        setPending(undefined)
      }
    }
  }

  return (
    <Popover
      open
      onOpenChange={(open, details) => {
        if (open) return
        const accidental = details.reason === 'outside-press'
          || details.reason === 'focus-out'
        if (accidental && prompt.trim()) {
          details.cancel()
          return
        }
        if (!accidental) rememberRewordPrompt(userId, prompt)
        onClose()
      }}
    >
      <Popover.Content
        anchor={anchor}
        align='end'
        collisionAvoidance={{ side: 'none', align: 'shift' }}
        initialFocus={inputRef}
        className='max-h-(--available-height) w-96 gap-2 overflow-hidden px-3 py-2'
      >
        <div className='flex shrink-0 items-center justify-between'>
          <Popover.Title className='flex items-center gap-2 text-base'>
            <SparklesIcon className='text-m3-primary size-4' />
            Reword
          </Popover.Title>
          <Popover.Close
            render={<RippleButton size='icon-sm' variant='stealth' />}
            aria-label='Close Reword'
          >
            <XIcon />
          </Popover.Close>
        </div>

        <div
          ref={bodyRef}
          className='min-h-0 space-y-2 overflow-y-auto overscroll-contain'
        >
          <div className='flex flex-col gap-1'>
            <div className='flex items-center justify-between'>
              <label htmlFor={promptId}>Prompt</label>
              <RewordPromptPicker
                onPick={(value) => {
                  setPrompt(value)
                  inputRef.current?.focus()
                }}
              />
            </div>
            <Textarea
              ref={inputRef}
              id={promptId}
              value={prompt}
              rows={2}
              className='max-h-40'
              maxLength={MAX_PROMPT_CONTENT_CHARS}
              onChange={(event) => setPrompt(event.target.value)}
              placeholder='How should the selected text change?'
            />
          </div>

          <WritingControls settings={settings} />
          {preview && (
            <div
              ref={previewRef}
              role='region'
              aria-label='Rewrite preview'
              aria-live='polite'
              tabIndex={0}
              className='bg-m3-surface-container-low max-h-[min(12rem,30dvh)] overflow-y-auto overscroll-contain rounded-md p-2 wrap-break-word whitespace-pre-wrap'
            >
              {preview}
            </div>
          )}
        </div>

        <div className='flex shrink-0 flex-wrap justify-end gap-1'>
          {preview && (
            <>
              <CopyRewriteButton preview={preview} />
              <RippleButton
                size='sm'
                variant='input'
                disabled={!!pending}
                onClick={() => void replace()}
              >
                {pending === 'replace' ? 'Replacing…' : 'Replace selection'}
              </RippleButton>
            </>
          )}
          <RippleButton
            size='sm'
            disabled={!!pending || !settings.modelId}
            onClick={() => void submit()}
          >
            {pending === 'generate' ? 'Rewording…' : 'Reword'}
          </RippleButton>
        </div>
      </Popover.Content>
    </Popover>
  )
}

function CopyRewriteButton({ preview }: { preview: string }) {
  const [copied, setCopied] = useTimeoutState(false, 2000)
  async function copy() {
    try {
      await writeClipboardText(preview)
      setCopied(true)
    } catch (error) {
      toastError(error, 'Could not copy the rewrite')
    }
  }
  return (
    <RippleButton
      size='sm'
      variant='stealth'
      onClick={() => void copy()}
      aria-live='polite'
    >
      {copied ? 'Copied' : 'Copy'}
    </RippleButton>
  )
}

export function WritingControls({ settings, document = false }: {
  settings: ReturnType<typeof useRewordSettings>
  document?: boolean
}) {
  return (
    <>
      {' '}
      <div className='grid grid-cols-2 gap-2'>
        <div className='flex min-w-0 flex-col gap-1'>
          <span>Model</span>
          <ModelPicker
            className='w-full'
            aria-label='Reword model'
            disabled={!settings.canPickModel}
            value={settings.modelId}
            selectedModel={settings.model}
            onValueChange={settings.pickModel}
          />
        </div>
        <div className='flex min-w-0 flex-col gap-1'>
          <span>Effort</span>
          <ReasoningPicker
            className='w-full'
            aria-label='Reword effort'
            disabled={!settings.canPickEffort}
            value={settings.effort}
            model={settings.model ?? null}
            placeholder='Select effort'
            onValueChange={(effort) => settings.update({ effort })}
          />
        </div>
      </div>

      <RewordContextControls
        document={document}
        context={settings.context}
        update={(patch, commit) =>
          settings.update({ context: { ...settings.context, ...patch } }, commit)}
      />
    </>
  )
}
