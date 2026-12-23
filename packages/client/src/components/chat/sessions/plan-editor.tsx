import { FullscreenEditor, fullscreenFill } from '@/components/ui'
import { codeEditorVariants } from '@/components/ui/code-editor'
import { EditorScrollArea } from '@/components/ui/editor-scroll-area'
import { useMathMode } from '@/hooks/chat'
import { useEditorBaseline } from '@/hooks/editor-baseline'
import type { MathMode } from '@/lib/chat'
import { normalizeMathDelimiters } from '@/lib/markdown/helpers'
import { setEditorMathMode } from '@/lib/tiptap/decorations'
import { editorKit, markdownEditorProps } from '@/lib/tiptap/kit'
import { normalizeParagraphLines } from '@/lib/tiptap/markdown-lines'
import { readMarkdownDocument, serializeDocumentToMarkdown, setEditorMarkdown } from '@/lib/tiptap/serialize'
import { cn } from '@/lib/utils'
import type { JSONContent } from '@tiptap/core'
import { useEditor } from '@tiptap/react'
import { useEffect, useImperativeHandle } from 'react'

/**
 * What the editor holds, in both the forms it is needed in: markdown to save
 * (potentially different after formatting), and the document to reopen.
 */
export type PlanSnapshot = {
  markdown: string
  doc: JSONContent
}

/** Imperative access to the plan editor's document. */
export type PlanEditorHandle = {
  /** Replaces the document's content. */
  write: (content: string | JSONContent) => void
}

export type PlanEditorProps = {
  /** Markdown the editor opens with, or a document to reopen. */
  initialContent: string | JSONContent
  /** Receives updated markdown and a lazy reader for the collapsed ProseMirror JSON. */
  onChange: (markdown: string, readDoc: () => JSONContent) => void
  /**
   * Receives `initialContent` as the editor itself serializes it, always
   * before the first `onChange` (before the initial format happens).
   */
  onBaseline?: (markdown: string) => void
  /** Called on the save shortcut. */
  onSave?: () => void
  /** Stable id identifying this editor while in fullscreen. */
  fullscreenId: string
  /** Extra controls, rendered in the editor's toolbar. */
  toolbar?: React.ReactNode
  ref?: React.Ref<PlanEditorHandle>
}

/** Markdown editor for session plans. */
export function PlanEditor({
  initialContent,
  onChange,
  onBaseline,
  onSave,
  fullscreenId,
  toolbar,
  ref,
}: PlanEditorProps) {
  const mathMode = useMathMode()
  const baseline = useEditorBaseline(onBaseline)

  const editor = useEditor({
    extensions: editorKit({ math: mathMode, tables: true }),
    content: forEditor(initialContent, mathMode),
    contentType: 'markdown',
    immediatelyRender: false,
    onTransaction({ editor: e, transaction }) {
      baseline(e, transaction.before)
    },
    onCreate({ editor: e }) {
      baseline(e)
    },
    onUpdate({ editor: e }) {
      const { doc } = e.state
      onChange(
        serializeDocumentToMarkdown(e, doc),
        () => readMarkdownDocument(e, doc).toJSON(),
      )
    },
    editorProps: markdownEditorProps({
      attributes: {
        class: 'min-h-full',
      },
      handleKeyDown: (_view, event) => {
        const save = event.key.toLowerCase() === 's' && !event.shiftKey
          && (event.metaKey || event.ctrlKey)
        if (!save || !onSave) return false
        event.preventDefault()
        onSave()
        return true
      },
    }),
  })

  useImperativeHandle(
    ref,
    () => ({
      write: (content) => {
        if (!editor) return
        const next = forEditor(content, mathMode)
        if (typeof next === 'string') setEditorMarkdown(editor, next)
        else editor.commands.setContent(next)
      },
    }),
    [editor, mathMode],
  )

  useEffect(() => {
    if (editor) setEditorMathMode(editor, mathMode)
  }, [editor, mathMode])

  return (
    <FullscreenEditor id={fullscreenId}>
      <div
        data-slot='editor-container'
        className={cn(
          codeEditorVariants({ variant: 'default' }),
          fullscreenFill,
        )}
      >
        <EditorScrollArea
          editor={editor}
          toolbar={<FullscreenEditor.Toolbar>{toolbar}</FullscreenEditor.Toolbar>}
        />
      </div>
    </FullscreenEditor>
  )
}

function forEditor(
  content: string | JSONContent,
  mathMode: MathMode,
): string | JSONContent {
  return typeof content !== 'string' || mathMode === 'off'
    ? typeof content === 'string' ? content : normalizeParagraphLines(content)
    : normalizeMathDelimiters(content)
}
