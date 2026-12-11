import { useMathMode } from '@/hooks/chat'
import { normalizeMathDelimiters } from '@/lib/markdown/helpers'
import {
  MentionDecoration,
  QuotedTextDecoration,
  setEditorMathMode,
} from '@/lib/tiptap/decorations'
import { ParagraphLines } from '@/lib/tiptap/decorations/paragraph-lines'
import {
  collectSourceSpans,
  sourceDelimiterRanges,
} from '@/lib/tiptap/inline-source'
import { editorKit } from '@/lib/tiptap/kit'
import { pasteTextLines } from '@/lib/tiptap/paste'
import { serializeDocumentToMarkdown } from '@/lib/tiptap/serialize'
import { cn } from '@/lib/utils'
import type { Node } from '@tiptap/pm/model'
import type { EditorView } from '@tiptap/pm/view'
import { EditorContent, useEditor } from '@tiptap/react'
import type { Editor } from '@tiptap/react'
import { useEffect, useRef } from 'react'

import { ExitFinalBlock } from './exit-final-block'
import { KeepCaretVisible } from './keep-caret-visible'
import { EditorContextMenu } from './menu/editor-context-menu'
import type { EditCaret, PendingSelection } from './message-edit-context'

export type RichTextEditorProps = {
  initialMarkdown: string
  onChange: (markdown: string) => void
  onSave?: () => void
  onCancel?: () => void
  pendingSelection?: PendingSelection | null
  onReady?: (editor: Editor) => void
  /** Placeholder shown when the editor is empty. */
  placeholder?: string
  /** Extra class applied to the contenteditable element. */
  editorClassName?: string
  /** ProseMirror keydown hook. Return true to stop default handling. */
  handleKeyDown?: (view: EditorView, event: KeyboardEvent) => boolean
  /** ProseMirror paste hook. Return true to suppress default paste. */
  handlePaste?: (view: EditorView, event: ClipboardEvent) => boolean
}

export function InlineEditor({
  initialMarkdown,
  onChange,
  onSave,
  onCancel,
  pendingSelection,
  onReady,
  placeholder,
  editorClassName,
  handleKeyDown,
  handlePaste,
}: RichTextEditorProps) {
  const mathMode = useMathMode()
  const content =
    mathMode === 'off'
      ? initialMarkdown
      : normalizeMathDelimiters(initialMarkdown)
  const editorRef = useRef<Editor | null>(null)
  const initialDocumentRef = useRef<Node | null>(null)
  const initialMarkdownRef = useRef(initialMarkdown)
  const onChangeRef = useRef(onChange)
  const onSaveRef = useRef(onSave)
  const handleKeyDownRef = useRef(handleKeyDown)
  const handlePasteRef = useRef(handlePaste)

  useEffect(() => {
    onChangeRef.current = onChange
    onSaveRef.current = onSave
    handleKeyDownRef.current = handleKeyDown
    handlePasteRef.current = handlePaste
  })

  function publishDraft(editor: Editor) {
    const unchanged = initialDocumentRef.current?.eq(editor.state.doc)
    onChangeRef.current(
      unchanged
        ? initialMarkdownRef.current
        : serializeDocumentToMarkdown(editor),
    )
  }

  const editor = useEditor({
    extensions: [
      ...editorKit({
        math: mathMode,
        tables: true,
        sourceLinks: true,
        trailingLines: false,
        placeholder,
      }),
      ParagraphLines,
      ExitFinalBlock,
      KeepCaretVisible,
      QuotedTextDecoration,
      MentionDecoration,
    ],
    content,
    contentType: 'markdown',
    immediatelyRender: false,
    onUpdate({ editor: e }) {
      publishDraft(e)
    },
    editorProps: {
      attributes: {
        'data-slot': 'editor',
        class: cn('chat-markdown', editorClassName),
      },
      handleKeyDown: (view, event) => {
        if (
          onSaveRef.current &&
          event.key.toLowerCase() === 's' &&
          (event.metaKey || event.ctrlKey)
        ) {
          event.preventDefault()
          if (editorRef.current) publishDraft(editorRef.current)
          onSaveRef.current()
          return true
        }
        return handleKeyDownRef.current?.(view, event) ?? false
      },
      handlePaste: (view, event) => {
        if (handlePasteRef.current?.(view, event)) return true
        const current = editorRef.current
        return current ? pasteTextLines(current, event) : false
      },
    },
  })

  useEffect(() => {
    editorRef.current = editor
    initialDocumentRef.current = editor?.state.doc ?? null
    return () => {
      if (editorRef.current === editor) editorRef.current = null
    }
  }, [editor])

  // Dispatch later changes to the editor
  useEffect(() => {
    if (editor) setEditorMathMode(editor, mathMode)
  }, [editor, mathMode])

  useEffect(() => {
    if (!editor) return
    if (pendingSelection) restoreEditSelection(editor, pendingSelection)
    onReady?.(editor)
    // pendingSelection and onReady are intentionally excluded
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editor])

  return (
    <EditorContextMenu editor={editor} onCancel={onCancel}>
      <EditorContent editor={editor} />
    </EditorContextMenu>
  )
}

/** Sets the initial selection without focusing or scrolling the editor. */
function restoreEditSelection(editor: Editor, selection: PendingSelection) {
  const { text, occurrenceIndex, caret, caretOffset } = selection
  if (text && findAndSelect(editor, text, occurrenceIndex)) return
  if (caret && placeEditCaret(editor, caret)) return
  if (caretOffset != null && placeCaret(editor, caretOffset)) return
  editor.commands.selectAll()
}

/**
 * Maps each non-whitespace character of the doc to its ProseMirror position,
 * applying the same normalization the rendered markdown uses.
 */
function buildTextPositions(editor: Editor): {
  docText: string
  posMap: number[]
} {
  const { doc } = editor.state
  const spans = editor.markdown ? collectSourceSpans(doc, editor.markdown) : []
  const hiddenPositions = new Set<number>()
  for (const range of sourceDelimiterRanges(spans)) {
    for (let pos = range.from; pos < range.to; pos++) hiddenPositions.add(pos)
  }
  let docText = ''
  const posMap: number[] = []

  doc.descendants((node, pos) => {
    if (node.isText && node.text) {
      for (let i = 0; i < node.text.length; i++) {
        const char = node.text[i]
        if (!/\s/.test(char) && !hiddenPositions.has(pos + i)) {
          let normChar = char
          // Undo smart quoting from the markdown renderer
          if (char === '\u2018' || char === '\u2019') normChar = "'"
          else if (char === '\u201C' || char === '\u201D') normChar = '"'
          docText += normChar
          posMap.push(pos + i)
        }
      }
    }
  })

  return { docText, posMap }
}

function placeCaret(editor: Editor, caretOffset: number): boolean {
  const { posMap } = buildTextPositions(editor)
  if (posMap.length === 0) return false
  const idx = Math.max(0, Math.min(caretOffset, posMap.length))
  const pos = idx < posMap.length ? posMap[idx] : posMap[posMap.length - 1] + 1
  editor.commands.setTextSelection(pos)
  return true
}

function placeEditCaret(editor: Editor, caret: EditCaret): boolean {
  if (caret.kind === 'text') return placeCaret(editor, caret.offset)
  return placeCodeCaret(editor, caret.blockIndex, caret.offset)
}

function placeCodeCaret(
  editor: Editor,
  blockIndex: number,
  caretOffset: number,
): boolean {
  let index = 0
  const target = { pos: -1, size: 0 }

  editor.state.doc.descendants((node, pos) => {
    if (target.pos !== -1) return false
    if (node.type.name !== 'codeBlock') return
    if (index === blockIndex) {
      target.pos = pos
      target.size = node.content.size
      return false
    }
    index += 1
  })

  if (target.pos === -1) return false
  const offset = Math.max(0, Math.min(caretOffset, target.size))
  editor.commands.setTextSelection(target.pos + 1 + offset)
  return true
}

function findAndSelect(
  editor: Editor,
  text: string,
  occurrenceIndex: number,
): boolean {
  if (!text) return false
  const normalize = (s: string) =>
    s
      .replace(/\s+/g, '')
      .replace(/[\u2018\u2019]/g, "'")
      .replace(/[\u201C\u201D]/g, '"')

  const strippedText = normalize(text)
  if (!strippedText) return false

  const { docText, posMap } = buildTextPositions(editor)

  const matches: { from: number; to: number }[] = []
  let searchPos = 0

  while (searchPos < docText.length) {
    const idx = docText.indexOf(strippedText, searchPos)
    if (idx === -1) break
    matches.push({
      from: posMap[idx],
      to: posMap[idx + strippedText.length - 1] + 1,
    })
    searchPos = idx + strippedText.length
  }

  if (matches.length === 0) return false
  const { from, to } = matches[Math.min(occurrenceIndex, matches.length - 1)]
  editor.commands.setTextSelection({ from, to })
  return true
}
