import { FadingText } from '@/components/ui/fading-text'
import { Settings2Icon, SparklesIcon, XIcon } from '@/components/ui/icons'
import { Popover } from '@/components/ui/popover'
import { RippleButton } from '@/components/ui/ripple-button'
import { Textarea } from '@/components/ui/textarea'
import { toastError } from '@/lib/notifications'
import { cn } from '@/lib/utils'
import type { Editor, EditorEvents } from '@tiptap/core'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { RewordPromptPicker } from '../chat/messages/reword/prompt-picker'
import { type GenerationProps, useGeneration } from './use-generation'
import { clearPreview, previewElements, showPreview } from './writing-preview'
import { PersonalSettings, type WritingPreferences } from './writing-settings'

type Props = GenerationProps & { editor: Editor; contextOpen: boolean; close: () => void }

/** A dismissed prompt or a click in the page margin can leave focus on the body. */
function writingShortcut(event: KeyboardEvent, editor: Editor) {
  const { target, key } = event
  if (key !== 'Tab' && key !== 'Escape') return false
  const modified = event.shiftKey || event.ctrlKey || event.metaKey || event.altKey
  if (event.isComposing || modified) return false
  if (!(target instanceof Element)) return false
  if (target === document.body || target.closest('[data-block-handle]')) return true
  if (!editor.view.dom.contains(target)) return false
  return key === 'Escape' || !target.closest('input, textarea, select')
}

export function Writing(props: Props) {
  const { editor, request, close, writing } = props
  const { isLoading, settings: { modelId } } = writing
  const generation = useGeneration(props)
  const { result, preview, display, pending } = generation
  const [edited, setCorrection] = useState<string>()
  const correction = edited ?? preview
  const { continuation, target, selection } = request
  const [elements] = useState(previewElements)
  const { toolbar, output } = elements
  const [prompt, setPrompt] = useState('')
  const [original, setOriginal] = useState(false)
  const dismissButton = useRef<HTMLButtonElement>(null)
  const input = useRef<HTMLTextAreaElement>(null)
  const started = useRef(false)
  const applying = useRef(false)
  const replace = !!display.text && !original
  const canAccept = !!preview && !pending && !original && !result?.correction
  const action = continuation ? 'Continue' : selection ? 'Reword' : 'Insert'

  function generate() {
    if (toolbar.contains(document.activeElement)) {
      dismissButton.current?.focus({ preventScroll: true })
    }
    setOriginal(false)
    setCorrection(undefined)
    generation.generate(prompt)
  }

  function accept() {
    if (!canAccept) return
    try {
      applying.current = true
      target.replace(preview)
      close()
    } catch (error) {
      toastError(error, 'Could not apply edit')
      close()
    }
  }

  function dismiss() {
    close()
    editor.commands.focus()
  }

  useEffect(() => {
    if (continuation && !isLoading && modelId && !started.current) {
      started.current = true
      void generate()
    }
  })

  useLayoutEffect(() => {
    function validate({ transaction }: EditorEvents['transaction']) {
      if (!transaction.docChanged || applying.current) return
      try {
        target.range()
      } catch (error) {
        close()
        toastError(error, 'This passage changed. Select it again.')
      }
    }
    target.attach()
    editor.on('transaction', validate)
    return () => {
      editor.off('transaction', validate)
      target.release()
      clearPreview(editor)
    }
  }, [editor, target, close])

  useLayoutEffect(() => {
    if (editor.isDestroyed) return
    try {
      showPreview(editor, target.range(), elements, replace)
    } catch {
      close()
    }
  }, [editor, target, elements, replace, close])

  useLayoutEffect(() => {
    if (pending || preview || result?.correction) return
    if (continuation && !started.current && (isLoading || modelId)) return
    input.current?.focus({ preventScroll: true })
    toolbar.scrollIntoView({ block: 'nearest' })
  }, [toolbar, continuation, pending, preview, modelId, isLoading, result?.correction])

  useEffect(() => {
    if (props.contextOpen) return
    const handle = (event: KeyboardEvent) => {
      if (!writingShortcut(event, editor)) return
      if (event.key === 'Escape') dismiss()
      else if (canAccept) accept()
      else return
      event.preventDefault()
      event.stopPropagation()
    }
    document.addEventListener('keydown', handle, true)
    return () => document.removeEventListener('keydown', handle, true)
  })

  const controls = (
    <div
      role='group'
      aria-label={action}
      className={cn(
        'bg-m3-surface-container flex flex-wrap items-center rounded-2xl border shadow-sm',
        pending ? 'w-fit gap-2 px-2 py-1' : 'gap-1 p-2',
      )}
    >
      <SparklesIcon className='text-primary mx-1 size-4' />
      {pending && <span role='status'>Writing…</span>}
      {result?.truncated && (
        <p className='basis-full text-xs'>
          Output limit reached. The passage may be incomplete.
        </p>
      )}
      {result?.correction && (
        <div className='min-w-0 flex-1 space-y-2'>
          <p>
            {preview
              ? 'Possible repeated text. Check the beginning before accepting.'
              : 'No usable continuation. Write your own or try again.'}
          </p>
          <Textarea
            aria-label='Correct suggestion'
            value={correction}
            onChange={event => setCorrection(event.target.value)}
          />
          <RippleButton
            size='sm'
            disabled={!correction.trim()}
            onClick={() => generation.correct(correction)}
          >
            Review correction
          </RippleButton>
          <RippleButton size='sm' variant='stealth' onClick={generate}>
            Try again
          </RippleButton>
        </div>
      )}
      {!pending && preview && !result?.correction && (
        <Review
          compare={!!selection}
          original={original}
          toggle={() => setOriginal(!original)}
          edit={() => {
            generation.edit()
            setOriginal(false)
          }}
          retry={generate}
          spacing={request.followsWord && /^ ?[\p{L}\p{N}]/u.test(preview)
            ? { preview, change: generation.correct }
            : undefined}
          accept={accept}
          continuation={continuation}
        />
      )}
      {!pending && !preview && !result?.correction && (
        <Prompt
          action={action}
          writing={writing}
          input={input}
          prompt={prompt}
          setPrompt={setPrompt}
          generate={generate}
        />
      )}
      <RippleButton
        ref={dismissButton}
        size='icon-sm'
        variant='stealth'
        aria-label='Dismiss'
        onClick={dismiss}
      >
        <XIcon />
      </RippleButton>
    </div>
  )
  return (
    <>
      {createPortal(controls, toolbar)}
      {replace && createPortal(
        <span
          role='status'
          aria-label='Writing preview'
          aria-busy={pending || display.text !== preview}
        >
          <FadingText {...display} />
        </span>,
        output,
      )}
    </>
  )
}

type ReviewProps = {
  compare: boolean
  original: boolean
  toggle: () => void
  edit: () => void
  retry: () => void
  spacing?: { preview: string; change: (value: string) => void }
  accept: () => void
  continuation: boolean
}

function Review(
  { compare, original, toggle, edit, retry, spacing, accept, continuation }: ReviewProps,
) {
  const hasSpace = spacing?.preview.startsWith(' ')
  return (
    <>
      {compare && (
        <RippleButton variant='stealth' size='sm' onClick={toggle}>
          {original ? 'Show rewrite' : 'Show original'}
        </RippleButton>
      )}
      {spacing && (
        <RippleButton
          size='sm'
          variant='stealth'
          onClick={() =>
            spacing.change(hasSpace ? spacing.preview.slice(1) : ' ' + spacing.preview)}
        >
          {hasSpace ? 'Remove space' : 'Add space'}
        </RippleButton>
      )}
      <div className='flex-1' />
      <RippleButton size='sm' variant='stealth' onClick={edit}>Edit prompt</RippleButton>
      <RippleButton size='sm' variant='input' onClick={retry}>Try again</RippleButton>
      <RippleButton size='sm' disabled={original} onClick={accept}>
        {continuation ? 'Accept · Tab' : 'Accept'}
      </RippleButton>
    </>
  )
}

type PromptProps = {
  action: 'Reword' | 'Insert' | 'Continue'
  writing: WritingPreferences
  input: React.Ref<HTMLTextAreaElement>
  prompt: string
  setPrompt: (value: string) => void
  generate: () => void
}

function Prompt({ action, writing, input, prompt, setPrompt, generate }: PromptProps) {
  return (
    <>
      <Textarea
        ref={input}
        rows={1}
        className='max-h-32 min-h-9 min-w-32 flex-1 border-0 bg-transparent px-1 py-1 text-sm shadow-none'
        aria-label='Writing instructions'
        placeholder={action === 'Reword'
          ? 'How should this change?'
          : 'What should I write?'}
        value={prompt}
        onChange={event => setPrompt(event.target.value)}
        onKeyDown={event => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing || event.shiftKey) {
            return
          }
          event.preventDefault()
          void generate()
        }}
      />
      <RewordPromptPicker onPick={setPrompt} />
      <Popover>
        <Popover.Trigger
          render={
            <RippleButton
              size='icon-sm'
              variant='stealth'
              aria-label='Writing settings'
            />
          }
        >
          <Settings2Icon />
        </Popover.Trigger>
        <Popover.Content className='max-h-[70dvh] w-80 space-y-3 overflow-auto p-3 text-sm'>
          <PersonalSettings writing={writing} />
        </Popover.Content>
      </Popover>
      <RippleButton
        size='sm'
        disabled={!writing.settings.modelId}
        onClick={() => void generate()}
      >
        {action}
      </RippleButton>
    </>
  )
}
