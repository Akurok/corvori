import type { CompletionSource } from '@/hooks/code-completion'
import { cn } from '@/lib/utils'
import { cva, type VariantProps } from 'class-variance-authority'
import { lazy, Suspense } from 'react'

export const codeEditorVariants = cva(
  'border-input bg-m3-surface-container-low relative flex max-h-full min-h-0 min-w-0 flex-1 cursor-text flex-col overflow-hidden rounded-2xl border transition-[color,box-shadow,border]',
  {
    variants: {
      variant: {
        default: null,
        outline: 'focus-within:border-ring focus-within:ring-ring focus-within:ring-1',
      },
    },
    defaultVariants: {
      variant: 'default',
    },
  },
)

export type CodeEditorProps = VariantProps<typeof codeEditorVariants> & {
  /** Current code, treated as the source of truth. External changes resync. */
  value: string
  onChange: (value: string) => void
  /** Stable id identifying this editor while in fullscreen. */
  fullscreenId: string
  /** Shiki language used for highlighting. Defaults to `javascript`. */
  language?: string
  /** Placeholder shown while empty. Mutually exclusive with `lineNumbers`. */
  placeholder?: string
  /** Show a line-number gutter. */
  lineNumbers?: boolean
  /** Wrapper class (border, sizing, scroll). */
  className?: string
  /** Class applied to the editable element. */
  editorClassName?: string
  autoFocus?: boolean
  /** Host-defined symbols or a contextual provider, merged with language support. */
  completions?: CompletionSource
}

const CodeEditorView = lazy(() =>
  import('./code-editor-view').then((mod) => ({ default: mod.CodeEditorView }))
)

/**
 * Lazy boundary for the TipTap code editor. Keeps TipTap and ProseMirror out
 * of settings chunks until a code editor is actually rendered.
 */
export function CodeEditor(props: CodeEditorProps) {
  return (
    <Suspense
      fallback={
        <div
          aria-busy='true'
          data-slot='code-editor-wrapper'
          className={cn(codeEditorVariants({ variant: props.variant }), props.className)}
        />
      }
    >
      <CodeEditorView {...props} />
    </Suspense>
  )
}
