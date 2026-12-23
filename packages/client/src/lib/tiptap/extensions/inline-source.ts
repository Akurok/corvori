import { mapRanges, mapTransactionsRanges, mergeRanges, stepChangedRanges } from '@/lib/tiptap/changed-ranges'
import { SourceHistory, sourcePresentation } from '@/lib/tiptap/extensions/source-history'
import { scanInlineSource, sourceDelimiterRanges } from '@/lib/tiptap/inline-source'
import type { PositionRange } from '@/lib/tiptap/lines'
import { normalizeParagraphLines } from '@/lib/tiptap/markdown-lines'
import { registerSourceManager } from '@/lib/tiptap/source-context'
import { headingPrefixSize } from '@/lib/tiptap/source-headings'
import { preventLinkNavigation } from '@/lib/tiptap/source-links'
import { collapseSourceDocument, hasRevealedSource, reconcileSource, SOURCE_MARK, sourceRuns } from '@/lib/tiptap/source-normalize'
import { SHELL_PREFIX } from '@cv/core/shell/command'
import { type Command, Extension, Mark } from '@tiptap/core'
import type { MarkdownManager } from '@tiptap/markdown'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet, type EditorView } from '@tiptap/pm/view'

type SourcePluginState = {
  revealed: readonly PositionRange[]
  decorations: DecorationSet
}

const sourceKey = new PluginKey<SourcePluginState>('markdownSource')

/** Collapses editable delimiters before block or native formatting commands. */
export const collapseShownMarkdownSource: Command = ({ editor, state, tr }) => {
  if (!editor.markdown) return true
  const revealed = sourceKey.getState(state)?.revealed
  if (revealed && !revealed.length && !tr.docChanged) return true
  const ranges = revealed
    ? [
      ...mapRanges(revealed, tr.mapping),
      ...(tr.docChanged ? stepChangedRanges(tr) : []),
    ]
    : undefined
  reconcileSource(tr, { manager: editor.markdown, ranges })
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
    const toggle = (name: string) => () =>
      this.editor.chain()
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
      const normalized = normalizeParagraphLines(content)
      const doc = editor.schema.nodeFromJSON(normalized)
      const migrated = collapseSourceDocument(
        doc,
        manager,
        !isShell(doc, hasShellMode(editor)),
      )
      editor.options.content = migrated === doc ? normalized : migrated.toJSON()
    }
  },
})

function hasShellMode(editor: Parameters<Command>[0]['editor']) {
  return editor.extensionManager.extensions.some((extension) =>
    extension.name === 'shellHighlight'
  )
}

function isShell(doc: Node, shellMode: boolean) {
  return shellMode && doc.firstChild?.textContent.startsWith(SHELL_PREFIX)
}

function sourcePlugin(manager: MarkdownManager, shellMode: boolean) {
  let view: EditorView | null = null
  let focused = false
  let mouseSelecting = false
  const reconcile = () => {
    if (view && !view.isDestroyed) {
      view.dispatch(view.state.tr.setSelection(view.state.selection))
    }
  }
  return new Plugin<SourcePluginState>({
    key: sourceKey,
    state: {
      init: (_, { doc }) => buildPluginState(doc, manager),
      apply: (tr, prev) => {
        if (!tr.docChanged) return prev
        const candidates = [
          ...mapRanges(prev.revealed, tr.mapping),
          ...stepChangedRanges(tr),
        ]
        return buildPluginState(tr.doc, manager, candidates)
      },
    },
    appendTransaction(transactions, oldState, state) {
      if (mouseSelecting || view?.composing) return null
      const changes = transactions.filter((tr) => !tr.getMeta(sourcePresentation))
      if (!changes.some((tr) => tr.docChanged || tr.selectionSet)) return null
      const literal = isShell(state.doc, shellMode)
        || changes.some((tr) => tr.getMeta('literalSource'))
      const leftLiteral = isShell(oldState.doc, shellMode) && !literal
      const docChanged = changes.some((tr) => tr.docChanged)
      const reveal = focused && !literal
      const revealed = sourceKey.getState(state)?.revealed ?? []
      if (!reveal && !docChanged && !revealed.length && !leftLiteral) return null

      const modified = docChanged ? changedSourceRanges(transactions) : []
      const oldSelection = mapTransactionsRanges(
        [{ from: oldState.selection.from, to: oldState.selection.to }],
        transactions,
      )
      const newSelection = { from: state.selection.from, to: state.selection.to }
      const tr = reconcileSource(state.tr, {
        manager,
        reveal,
        revealRanges: true,
        scanPlainText: !literal && docChanged,
        ranges: leftLiteral
          ? undefined
          : [...revealed, ...oldSelection, newSelection, ...modified],
        scanRanges: leftLiteral ? undefined : modified,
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
      decorations: (state) =>
        sourceKey.getState(state)?.decorations ?? DecorationSet.empty,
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

function changedSourceRanges(transactions: readonly Transaction[]): PositionRange[] {
  const ranges: PositionRange[] = []
  for (let i = 0; i < transactions.length; i++) {
    const tr = transactions[i]
    if (tr.getMeta(sourcePresentation) || !tr.docChanged) continue
    ranges.push(...mapTransactionsRanges(stepChangedRanges(tr), transactions, i + 1))
  }
  return ranges
}

function buildPluginState(
  doc: Node,
  manager: MarkdownManager,
  candidates?: readonly PositionRange[],
): SourcePluginState {
  const revealed: PositionRange[] = []
  const decorations: Decoration[] = []
  const visit = (node: Node, pos: number) => {
    if (!node.isTextblock) return
    if (node.type.spec.code || !hasRevealedSource(node)) return false
    if (revealed.at(-1)?.from === pos) return false
    revealed.push({ from: pos, to: pos + node.nodeSize })
    decorateBlock(doc, node, pos, manager, decorations)
    return false
  }
  if (!candidates) {
    doc.descendants(visit)
  } else {
    for (const range of mergeRanges(candidates, doc.content.size, 1)) {
      doc.nodesBetween(range.from, range.to, visit)
    }
  }
  return {
    revealed,
    decorations: decorations.length
      ? DecorationSet.create(doc, decorations)
      : DecorationSet.empty,
  }
}

function decorateBlock(
  doc: Node,
  node: Node,
  pos: number,
  manager: MarkdownManager,
  decorations: Decoration[],
): void {
  const base = pos + 1
  const prefix = headingPrefixSize(node)
  if (prefix) decorations.push(delimiter(base, base + prefix))
  for (const range of sourceRuns(node, base)) {
    const spans = scanInlineSource(manager, doc.textBetween(range.from, range.to))
    for (const span of spans) {
      decorations.push(
        Decoration.inline(range.from + span.contentFrom, range.from + span.contentTo, {
          class: `md-source-${span.format}`,
        }),
      )
    }
    for (const { from, to } of sourceDelimiterRanges(spans)) {
      decorations.push(delimiter(range.from + from, range.from + to))
    }
  }
}

function delimiter(from: number, to: number) {
  return Decoration.inline(from, to, { class: 'md-source-delimiter' })
}
