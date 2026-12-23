import { useCodeCompletion } from '@/hooks/code-completion'
import { javascriptSource } from '@/lib/completion/javascript-source'
import { handleSelectAllDelete } from '@/lib/editor-clear'
import { themeName } from '@/lib/shiki/theme'
import { CodeEdit } from '@/lib/tiptap/extensions/code-edit'
import { RevealInsert } from '@/lib/tiptap/extensions/reveal-insert'
import { SnippetStops } from '@/lib/tiptap/extensions/snippet-stops'
import { TabIndent } from '@/lib/tiptap/extensions/tab-indent'
import { XmlTags } from '@/lib/tiptap/extensions/xml-tags'
import { cn } from '@/lib/utils'
import { Node } from '@tiptap/core'
import { Placeholder } from '@tiptap/extension-placeholder'
import type { Editor } from '@tiptap/react'
import { useEditor } from '@tiptap/react'
import { StarterKit } from '@tiptap/starter-kit'
import type { MouseEvent } from 'react'
import { useEffect, useMemo, useRef } from 'react'

import { CodeBlockShiki } from './code-block-shiki'
import { type CodeEditorProps, codeEditorVariants } from './code-editor'
import { EditorScrollArea } from './editor-scroll-area'
import { FullscreenEditor, fullscreenFill } from './fullscreen-editor'

/** TipTap-backed code editor with syntax highlighting and indent support. */
export function CodeEditorView({
  value,
  onChange,
  fullscreenId,
  language = 'javascript',
  placeholder,
  lineNumbers = false,
  className,
  editorClassName,
  autoFocus = false,
  variant,
  completions,
}: CodeEditorProps) {
  const onChangeRef = useRef(onChange)
  useEffect(() => {
    onChangeRef.current = onChange
  })

  const editor = useEditor({
    extensions: [
      StarterKit.configure({
        document: false,
        codeBlock: false,
        gapcursor: false,
        dropcursor: false,
      }),
      CodeDocument,
      CodeBlockShiki.configure({
        themes: { light: themeName, dark: themeName },
        highlighter: () => import('@/lib/shiki/core').then((mod) => mod.getHighlighter()),
        defaultLanguage: language,
        exitOnArrowUp: false,
        exitOnArrowDown: false,
        exitOnTripleEnter: false,
        debounce: 60,
        lineNumbers,
      }),
      CodeEdit,
      XmlTags,
      RevealInsert,
      SnippetStops,
      // CodeEdit already handles Tab, this guards odd selection states
      TabIndent,
      ...(placeholder && !lineNumbers
        ? [Placeholder.configure({ placeholder })]
        : []),
    ],
    content: toDoc(value, language),
    immediatelyRender: false,
    autofocus: autoFocus ? 'end' : false,
    onUpdate({ editor: e }) {
      onChangeRef.current(getCode(e))
    },
    editorProps: {
      attributes: {
        'data-slot': 'code-editor',
        role: 'textbox',
        'aria-multiline': 'true',
        class: cn(
          'size-full min-h-16 [&_pre]:pr-10! group-data-[fullscreen]/fullscreen:[&_pre]:pr-4!',
          editorClassName,
        ),
        spellcheck: 'false',
      },
      handleKeyDown: (view, event) =>
        handleSelectAllDelete(view, event, { preserveBlock: true }),
    },
  })

  // Resync when the value changes from outside while unfocused
  useEffect(() => {
    if (!editor || editor.isFocused || value === getCode(editor)) return
    editor.commands.setContent(toDoc(value, language), { emitUpdate: false })
  }, [editor, value, language])

  const completionSource = useMemo(
    () =>
      ['javascript', 'js'].includes(language)
        ? javascriptSource(completions)
        : completions,
    [language, completions],
  )
  const completionPopup = useCodeCompletion(editor, completionSource, {
    language,
  })

  function focusEditor(event: MouseEvent<HTMLDivElement>) {
    const target = event.target
    if (!(target instanceof Element)) return
    if (target.closest('[contenteditable="true"]')) return
    if (target.closest('[data-slot="fullscreen-toolbar"]')) return

    editor?.commands.focus('end')
  }

  return (
    <FullscreenEditor id={fullscreenId}>
      <div
        data-slot='code-editor-wrapper'
        className={cn(
          codeEditorVariants({ variant }),
          className,
          fullscreenFill,
        )}
        onMouseDown={focusEditor}
      >
        <EditorScrollArea
          className='flex'
          editor={editor}
          toolbar={<FullscreenEditor.Toolbar />}
        />
        {completionPopup}
      </div>
    </FullscreenEditor>
  )
}

/** A document whose only content is a single code block. */
const CodeDocument = Node.create({
  name: 'doc',
  topNode: true,
  content: 'codeBlock',
})

function toDoc(value: string, language: string) {
  return {
    type: 'doc',
    content: [
      {
        type: 'codeBlock',
        attrs: { language },
        content: value ? [{ type: 'text', text: value }] : [],
      },
    ],
  }
}

function getCode(editor: Editor): string {
  const { doc } = editor.state
  return doc.textBetween(0, doc.content.size, '\n')
}
