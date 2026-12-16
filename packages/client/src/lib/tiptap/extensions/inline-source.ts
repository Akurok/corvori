import { normalizeParagraphLines } from '@/lib/tiptap/markdown-lines'
import { sourcePresentation, SourceHistory } from '@/lib/tiptap/extensions/source-history'
import { scanInlineSource, sourceDelimiterRanges } from '@/lib/tiptap/inline-source'
import { registerSourceManager } from '@/lib/tiptap/source-context'
import { headingPrefixSize } from '@/lib/tiptap/source-headings'
import { preventLinkNavigation } from '@/lib/tiptap/source-links'
import {
  collapseSourceDocument,
  reconcileSource,
  SOURCE_MARK,
  sourceRuns,
} from '@/lib/tiptap/source-normalize'
import { SHELL_PREFIX } from '@cv/core/shell/command'
import { type Command, Extension, Mark } from '@tiptap/core'
import type { MarkdownManager } from '@tiptap/markdown'
import type { Node } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

/** Collapses editable delimiters before block or native formatting commands. */
export const collapseShownMarkdownSource: Command = ({ editor, tr }) => {
  if (editor.markdown) reconcileSource(tr, { manager: editor.markdown })
  return true
}

/** Uses native marks outside the selection and editable Markdown at the caret. */
export const InlineSource = Mark.create({
  name: SOURCE_MARK,
  priority: 1001,
  inclusive: true,

  renderHTML: () => ['span', { class: 'markdown-source' }, 0],

  addExtensions: () => [SourceHistory, SourceMigration],

  addKeyboardShortcuts() {
    const toggle = (name: string) => () => this.editor.chain()
      .command(collapseShownMarkdownSource).toggleMark(name).run()
    return {
      'Mod-b': toggle('bold'),
      'Mod-i': toggle('italic'),
      'Mod-e': toggle('code'),
      'Mod-Shift-s': toggle('strike'),
    }
  },

  addProseMirrorPlugins() {
    const manager = this.editor.markdown
    return manager ? [sourcePlugin(manager, hasShellMode(this.editor))] : []
  },
})

const SourceMigration = Extension.create({
  name: 'markdownSourceMigration',
  priority: 40,
  onBeforeCreate() {
    const { editor } = this
    const manager = editor.markdown
    if (!manager) return
    registerSourceManager(editor.schema, manager)
    const { content } = editor.options
    if (content && typeof content !== 'string' && !Array.isArray(content)) {
      const doc = editor.schema.nodeFromJSON(normalizeParagraphLines(content))
      editor.options.content = collapseSourceDocument(doc, manager, !isShell(doc, hasShellMode(editor))).toJSON()
    }
  },
})

function hasShellMode(editor: Parameters<Command>[0]['editor']) {
  return editor.extensionManager.extensions.some((extension) => extension.name === 'shellHighlight')
}

function isShell(doc: Node, shellMode: boolean) {
  return shellMode && doc.firstChild?.textContent.startsWith(SHELL_PREFIX)
}

function sourcePlugin(manager: MarkdownManager, shellMode: boolean) {
  let view: EditorView | null = null
  let focused = false
  let mouseSelecting = false
  const decorationCache = new WeakMap<Node, DecorationSet>()
  const reconcile = () => {
    if (view && !view.isDestroyed) view.dispatch(view.state.tr.setSelection(view.state.selection))
  }
  return new Plugin({
    appendTransaction(transactions, _, state) {
      if (mouseSelecting || view?.composing) return null
      const changes = transactions.filter((tr) => !tr.getMeta(sourcePresentation))
      if (!changes.some((tr) => tr.docChanged || tr.selectionSet)) return null
      const literal = isShell(state.doc, shellMode) || changes.some((tr) => tr.getMeta('literalSource'))
      const tr = reconcileSource(state.tr, {
        manager,
        reveal: focused && !literal,
        revealRanges: true,
        scanPlainText: !literal && changes.some((tr) => tr.docChanged),
      })
      return tr.docChanged ? tr.setMeta(sourcePresentation, true) : null
    },
    view(editorView) {
      view = editorView
      const target = editorView.dom.ownerDocument.defaultView
      const release = () => {
        if (!mouseSelecting) return
        mouseSelecting = false
        if (view?.state.selection.empty) reconcile()
      }
      for (const event of pointerEnd) target?.addEventListener(event, release)
      return {
        destroy() {
          for (const event of pointerEnd) target?.removeEventListener(event, release)
          view = null
        },
      }
    },
    props: {
      decorations: ({ doc }) => {
        let decorations = decorationCache.get(doc)
        if (!decorations) {
          decorations = decorate(doc, manager)
          decorationCache.set(doc, decorations)
        }
        return decorations
      },
      handleDOMEvents: {
        click: preventLinkNavigation,
        auxclick: preventLinkNavigation,
        mousedown: (_, event) => {
          mouseSelecting = event.button === 0
          return false
        },
        focus: () => {
          focused = true
          reconcile()
          return false
        },
        blur: () => {
          focused = false
          mouseSelecting = false
          reconcile()
          return false
        },
      },
    },
  })
}

const pointerEnd = ['mouseup', 'dragstart', 'contextmenu']

function decorate(doc: Node, manager: MarkdownManager): DecorationSet {
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (!node.isTextblock) return
    const base = pos + 1
    const prefix = headingPrefixSize(node)
    if (prefix) decorations.push(delimiter(base, base + prefix))
    for (const range of sourceRuns(node, base)) {
      const spans = scanInlineSource(manager, doc.textBetween(range.from, range.to))
      for (const span of spans) {
        decorations.push(Decoration.inline(range.from + span.contentFrom, range.from + span.contentTo, {
          class: `md-source-${span.format}`,
        }))
      }
      for (const { from, to } of sourceDelimiterRanges(spans)) {
        decorations.push(delimiter(range.from + from, range.from + to))
      }
    }
    return false
  })
  return DecorationSet.create(doc, decorations)
}

function delimiter(from: number, to: number) {
  return Decoration.inline(from, to, { class: 'md-source-delimiter' })
}
