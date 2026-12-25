import { CodeBlockShiki } from '@/components/ui/code-block-shiki'
import type { MathMode } from '@/lib/chat'
import { handleSelectAllDelete } from '@/lib/editor-clear'
import { themeName } from '@/lib/shiki/theme'
import { HtmlDecoration } from '@/lib/tiptap/decorations/html'
import { MathDecoration } from '@/lib/tiptap/decorations/math'
import { BlankLineSelection } from '@/lib/tiptap/extensions/blank-line-selection'
import { BlockNavigation } from '@/lib/tiptap/extensions/block-navigation'
import { BlockOpeners } from '@/lib/tiptap/extensions/block-openers'
import { CodeEdit } from '@/lib/tiptap/extensions/code-edit'
import { EditableLines } from '@/lib/tiptap/extensions/editable-lines'
import { HardBreakKeys } from '@/lib/tiptap/extensions/hard-break'
import { InlineSource } from '@/lib/tiptap/extensions/inline-source'
import { BlockNewline } from '@/lib/tiptap/extensions/line-breaks'
import { LineStarterKit } from '@/lib/tiptap/extensions/line-starter-kit'
import { MarkExit } from '@/lib/tiptap/extensions/mark-exit'
import { MarkdownClipboard } from '@/lib/tiptap/extensions/markdown-clipboard'
import { MarkdownMath } from '@/lib/tiptap/extensions/markdown-math'
import { RevealInsert } from '@/lib/tiptap/extensions/reveal-insert'
import { ImageSource, SourceMarkdown } from '@/lib/tiptap/extensions/source-markdown'
import { TabIndent } from '@/lib/tiptap/extensions/tab-indent'
import { XmlTags } from '@/lib/tiptap/extensions/xml-tags'
import { pasteMarkdownText, pastePlainText } from '@/lib/tiptap/paste'
import { type Editor, Extension, type Extensions } from '@tiptap/core'
import { Placeholder } from '@tiptap/extension-placeholder'
import { Table } from '@tiptap/extension-table'
import { TableCell } from '@tiptap/extension-table-cell'
import { TableHeader } from '@tiptap/extension-table-header'
import { TableRow } from '@tiptap/extension-table-row'
import type { Slice } from '@tiptap/pm/model'
import type { EditorProps } from '@tiptap/pm/view'

/** Require a URL prefix or email address before linking a Linkify match. */
function shouldAutoLink(text: string): boolean {
  return /^(?:[a-z][a-z\d+.-]*:\/\/|www\.|mailto:)/i.test(text)
    || /^[^\s@/:]+@[^\s@/:]+\.[^\s@/:]+$/.test(text)
}

export type EditorKitOptions = {
  /**
   * Adds math tokenizing and preview. Pass the current mode even when it is
   * `off`, so that switching it later has a plugin to talk to (see
   * `setEditorMathMode`). Omit it entirely for editors without math.
   */
  math?: MathMode
  /** Adds the table node set. */
  tables?: boolean
  /** Keep soft breaks inside a paragraph and separate paragraphs with blank lines. */
  paragraphs?: boolean
  /** Static placeholder. Editors with a dynamic one should append their own. */
  placeholder?: string
  /** Highlight delay for code blocks while typing. */
  debounce?: number
  /** Keeps loaded trailing blank lines and appends space after terminal blocks. */
  trailingLines?: boolean
  /** Extensions that belong to one surface. */
  extraExtensions?: Extensions
}

/** Shared extensions for every markdown editor. */
export function editorKit({
  math,
  tables,
  placeholder,
  debounce,
  trailingLines = true,
  paragraphs = false,
  extraExtensions = [],
}: EditorKitOptions = {}): Extensions {
  return [
    LineStarterKit.configure({
      codeBlock: false,
      hardBreak: false,
      // Enter can create a paragraph after these blocks as needed.
      trailingNode: trailingLines && {
        notAfter: ['bulletList', 'orderedList', 'heading'],
      },
      undoRedo: false,
      link: {
        protocols: ['attachment'],
        openOnClick: false,
        shouldAutoLink,
      },
    }),
    CodeBlockShiki.configure({
      themes: { light: themeName, dark: themeName },
      highlighter: () => import('@/lib/shiki/core').then((mod) => mod.getHighlighter()),
      lineNumbers: true,
      showHeader: true,
      exitOnArrowUp: false,
      exitOnArrowDown: false,
      ...(debounce == null ? {} : { debounce }),
    }),
    paragraphs
      ? SourceMarkdown.configure({ markedOptions: { breaks: true } })
      : SourceMarkdown,
    ImageSource,
    InlineSource,
    EditableLines.configure({
      trimTrailingBlankLinesOnLoad: !trailingLines,
    }),
    ...(math
      ? [MarkdownMath, MathDecoration.configure({ mathMode: math })]
      : []),
    ...(tables
      ? [
        Table.configure({ resizable: false }),
        TableRow,
        TableCell,
        TableHeader,
      ]
      : [LiteralMarkdownTable]),
    HtmlDecoration,
    MarkdownClipboard,
    CodeEdit,
    XmlTags,
    BlockNewline.configure({ paragraphs }),
    MarkExit,
    HardBreakKeys,
    BlockOpeners,
    BlockNavigation,
    BlankLineSelection,
    RevealInsert,
    TabIndent,
    ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
    ...extraExtensions,
  ]
}

/** Keeps table Markdown intact for surfaces without the table node set. */
const LiteralMarkdownTable = Extension.create({
  name: 'literalMarkdownTable',
  markdownTokenName: 'table',
  parseMarkdown(token) {
    return (token.raw ?? '').replace(/\n$/, '').split('\n').map((text) => ({
      type: 'paragraph',
      ...(text && { content: [{ type: 'text', text }] }),
    }))
  },
})

type MarkdownEditorProps = Pick<EditorProps, 'handleKeyDown' | 'handlePaste'> & {
  attributes?: Record<string, string>
}

/** Supplies the shared editable surface and default clipboard and keyboard handling. */
export function markdownEditorProps({
  attributes,
  handleKeyDown,
  handlePaste,
}: MarkdownEditorProps = {}): EditorProps {
  const plainTextPastes = new WeakSet<Slice>()
  return {
    attributes: {
      ...attributes,
      'data-slot': 'editor',
      class: ['markdown-editor', attributes?.class].filter(Boolean).join(' '),
    },
    handleKeyDown: (view, event) =>
      handleKeyDown?.(view, event) || handleSelectAllDelete(view, event),
    transformPasted: (slice, view, plain) => {
      // ProseMirror also sets plain for ordinary pastes inside code blocks.
      if (plain && !view.state.selection.$from.parent.type.spec.code) {
        plainTextPastes.add(slice)
      }
      return slice
    },
    handlePaste: (view, event, slice) => {
      if (plainTextPastes.delete(slice)) return pastePlainText(view, event, slice)
      if (handlePaste?.(view, event, slice)) return true
      // The text fallback can turn HTML list indentation into Markdown code.
      if (containsList(slice)) return false
      const { editor } = view.dom as HTMLElement & { editor?: Editor }
      return editor ? pasteMarkdownText(editor, event) : false
    },
  }
}

function containsList(slice: Slice): boolean {
  let found = false
  slice.content.descendants(({ type }) => {
    if (type.name === 'bulletList' || type.name === 'orderedList') found = true
    return !found
  })
  return found
}
