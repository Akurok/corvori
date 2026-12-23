import { codeEditorVariants } from '@/components/ui/code-editor'
import type { EditorDocumentHandle } from '@/lib/tiptap/handle'
import { cn } from '@/lib/utils'
import type { JSONContent } from '@tiptap/core'
import { lazy, Suspense } from 'react'

export type PromptContentEditorProps = {
  value: string
  onChange: (value: string) => void
  /**
   * Document to open on in place of parsing `value`, for content restored from
   * a draft.
   */
  doc?: JSONContent
  /**
   * Receives `value` as the editor itself serializes it, always before the
   * first `onChange`. See {@link useEditorBaseline}.
   */
  onBaseline?: (markdown: string) => void
  /** Stable id identifying this editor while in fullscreen. */
  fullscreenId: string
  placeholder?: string
  labelledBy?: string
  required?: boolean
  autoFocus?: boolean
  className?: string
  ref?: React.Ref<EditorDocumentHandle>
}

const PromptContentEditorView = lazy(() =>
  import('./prompt-content-editor-view').then((mod) => ({
    default: mod.PromptContentEditorView,
  }))
)

/**
 * Lazy boundary for the prompt markdown editor. Keeps TipTap and ProseMirror
 * out of settings chunks until a prompt or reminder editor is actually opened.
 */
export function PromptContentEditor(props: PromptContentEditorProps) {
  return (
    <Suspense
      fallback={
        <div
          aria-busy='true'
          data-slot='editor-container'
          className={cn(codeEditorVariants({ variant: 'default' }), props.className)}
        />
      }
    >
      <PromptContentEditorView {...props} />
    </Suspense>
  )
}
