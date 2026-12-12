import { CodeBlockShiki } from '@/components/ui/code-block-shiki'
import type { MathMode } from '@/lib/chat'
import { getHighlighter } from '@/lib/shiki/core'
import { theme, themeName } from '@/lib/shiki/theme'
import { HtmlDecoration } from '@/lib/tiptap/decorations/html'
import { MathDecoration } from '@/lib/tiptap/decorations/math'
import { ProseCaret } from '@/lib/tiptap/decorations/prose-caret'
import { BlockOpeners } from '@/lib/tiptap/extensions/block-openers'
import { CodeEdit } from '@/lib/tiptap/extensions/code-edit'
import { EditableLines } from '@/lib/tiptap/extensions/editable-lines'
import { HardBreakKeys } from '@/lib/tiptap/extensions/hard-break'
import { InlineSource } from '@/lib/tiptap/extensions/inline-source'
import { LineBreaks, ParagraphBreaks } from '@/lib/tiptap/extensions/line-breaks'
import { LineStarterKit } from '@/lib/tiptap/extensions/line-starter-kit'
import { MarkExit } from '@/lib/tiptap/extensions/mark-exit'
import { MarkdownClipboard } from '@/lib/tiptap/extensions/markdown-clipboard'
import { MarkdownMath } from '@/lib/tiptap/extensions/markdown-math'
import { RevealInsert } from '@/lib/tiptap/extensions/reveal-insert'
import { SourceMarkdown } from '@/lib/tiptap/extensions/source-markdown'
import { TabIndent } from '@/lib/tiptap/extensions/tab-indent'
import { XmlTags } from '@/lib/tiptap/extensions/xml-tags'
import type { Extensions } from '@tiptap/core'
import { Placeholder } from '@tiptap/extension-placeholder'
import { Table } from '@tiptap/extension-table'
import { TableCell } from '@tiptap/extension-table-cell'
import { TableHeader } from '@tiptap/extension-table-header'
import { TableRow } from '@tiptap/extension-table-row'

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
  /** Keeps the Markdown label and destination editable in message text. */
  sourceLinks?: boolean
  /** Static placeholder. Editors with a dynamic one should append their own. */
  placeholder?: string
  /** Highlight delay for code blocks while typing. */
  debounce?: number
  /** Keeps loaded trailing blank lines and appends space after terminal blocks. */
  trailingLines?: boolean
  /**
   * Stores a block break as a single newline rather than a blank line, which
   * copied text follows (see `serializeBlocksToMarkdown`).
   */
  collapseBlocks?: boolean
  /** Keep prose paragraphs as independent blocks when typing and parsing. */
  paragraphBlocks?: boolean
}

/** Shared extensions for every markdown editor. */
export function editorKit({
  math,
  tables,
  sourceLinks = false,
  placeholder,
  debounce,
  trailingLines = true,
  collapseBlocks = false,
  paragraphBlocks = false,
}: EditorKitOptions = {}): Extensions {
  return [
    LineStarterKit.configure({
      codeBlock: false,
      hardBreak: false,
      // Enter can create a paragraph after these blocks as needed.
      trailingNode: trailingLines && {
        notAfter: ['bulletList', 'orderedList', 'heading'],
      },
      sourceLinks,
      link: {
        protocols: ['attachment'],
        openOnClick: false,
        shouldAutoLink,
        ...(sourceLinks ? { autolink: false, linkOnPaste: false } : {}),
      },
    }),
    CodeBlockShiki.configure({
      themes: { light: themeName, dark: themeName },
      customThemes: [theme],
      highlighter: getHighlighter(),
      lineNumbers: true,
      ...(debounce == null ? {} : { debounce }),
    }),
    SourceMarkdown,
    InlineSource.configure({ sourceLinks }),
    EditableLines.configure({
      collapseBlocks,
      paragraphBlocks,
      trimTrailingBlankLinesOnLoad: !trailingLines,
    }),
    ProseCaret,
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
      : []),
    HtmlDecoration,
    MarkdownClipboard.configure({ collapseBlocks }),
    CodeEdit,
    XmlTags,
    paragraphBlocks ? ParagraphBreaks : LineBreaks,
    MarkExit,
    HardBreakKeys,
    BlockOpeners,
    RevealInsert,
    TabIndent,
    ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
  ]
}
