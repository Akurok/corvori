import { fullscreenGrow } from '@/components/ui'
import { usePlaceholder } from '@/hooks/chat/composer-placeholder'
import { isCovered } from '@/lib/focus-return'
import { MentionDecoration } from '@/lib/tiptap/decorations/mention'
import { ShellHighlight } from '@/lib/tiptap/decorations/shell'
import { BlankLineNavigation } from '@/lib/tiptap/extensions/blank-line-navigation'
import { editorKit } from '@/lib/tiptap/kit'
import { cn } from '@/lib/utils'
import type { Slice } from '@tiptap/pm/model'
import { Selection, TextSelection } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { EditorContent, useEditor } from '@tiptap/react'
import type { Editor } from '@tiptap/react'
import { useEffect, useMemo, useRef } from 'react'

export type ComposerEditorProps = {
  placeholder?: string
  autoFocus?: boolean
  editorClassName?: string
  onReady?: (editor: Editor) => void
  /** ProseMirror keydown hook. Return true to stop default handling. */
  handleKeyDown?: (view: EditorView, event: KeyboardEvent) => boolean
  /** ProseMirror paste hook. Return true to suppress default paste. */
  handlePaste?: (
    view: EditorView,
    event: ClipboardEvent,
    slice: Slice,
  ) => boolean
}

export function ComposerEditor({
  placeholder,
  autoFocus = true,
  editorClassName,
  onReady,
  handleKeyDown,
  handlePaste,
}: ComposerEditorProps) {
  const handleKeyDownRef = useRef(handleKeyDown)
  const handlePasteRef = useRef(handlePaste)
  const { extension: placeholderExtension, setEditor: setPlaceholderEditor } =
    usePlaceholder(placeholder)

  useEffect(() => {
    handleKeyDownRef.current = handleKeyDown
    handlePasteRef.current = handlePaste
  })

  const extensions = useMemo(
    () => [
      ...editorKit({ debounce: 60, collapseBlocks: true }),
      BlankLineNavigation,
      MentionDecoration,
      ShellHighlight,
      placeholderExtension,
    ],
    [placeholderExtension],
  )

  const editor = useEditor({
    extensions,
    immediatelyRender: false,
    onSelectionUpdate: ({ editor, transaction }) => {
      if (!transaction.getMeta('pointer')) scheduleComposerStart(editor.view)
    },
    editorProps: {
      attributes: {
        'data-slot': 'editor',
        class: cn(
          'min-h-9 group-data-[fullscreen]/fullscreen:min-h-full',
          editorClassName,
        ),
      },
      handleKeyDown: (view, event) => {
        if (handleKeyDownRef.current?.(view, event)) return true
        // Home can leave the selection unchanged after manual scrolling.
        if (event.key === 'Home') scheduleComposerStart(view)
        return false
      },
      handlePaste: (view, event, slice) =>
        handlePasteRef.current?.(view, event, slice) ?? false,
    },
  })

  useEffect(() => {
    setPlaceholderEditor(editor)
    return () => setPlaceholderEditor(null)
  }, [editor, setPlaceholderEditor])

  useEffect(() => {
    if (!editor) return
    // Focus only if not covered by a modal
    if (autoFocus && !isCovered(editor.view.dom)) {
      editor.view.dom.focus({ preventScroll: true })
      editor.commands.focus('end', { scrollIntoView: false })
    }
    onReady?.(editor)
    // onReady is intentionally excluded
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor])

  return (
    <div data-slot="editor-container" className={fullscreenGrow}>
      <EditorContent className={fullscreenGrow} editor={editor} />
    </div>
  )
}

/** Reveals the top inset after the browser has scrolled the caret into view. */
function scheduleComposerStart(view: EditorView) {
  const viewport = view.dom.closest<HTMLElement>(
    '[data-slot="composer-scroll-viewport"]',
  )
  if (!viewport?.scrollTop) return

  const { doc, selection } = view.state
  if (!(selection instanceof TextSelection) || !selection.empty) return
  const start = Selection.atStart(doc)
  if (!selection.$head.sameParent(start.$head)) return

  requestAnimationFrame(() => {
    if (view.isDestroyed || !view.hasFocus() || view.composing) return
    if (!view.state.selection.eq(selection)) return
    if (view.endOfTextblock('up')) viewport.scrollTop = 0
  })
}
