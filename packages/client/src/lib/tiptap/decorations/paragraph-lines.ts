import { Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey } from '@tiptap/pm/state'
import type { EditorView } from '@tiptap/pm/view'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

type ParagraphLayout = {
  gaps: DecorationSet
  lines: DecorationSet
}

const paragraphLinesKey = new PluginKey<ParagraphLayout>('paragraphLines')

/** Preserves loaded paragraph gaps and lets new lines keep their height. */
export const ParagraphLines = Extension.create({
  name: 'paragraphLines',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: paragraphLinesKey,
        state: {
          init: (_, { doc }) => paragraphLayout(doc, initialGaps(doc)),
          apply: (tr, previous) => {
            if (!tr.docChanged) return previous
            const gaps = previous.gaps.map(tr.mapping, tr.doc)
            return paragraphLayout(tr.doc, gaps)
          },
        },
        props: {
          decorations: (state) => paragraphLinesKey.getState(state)?.lines,
        },
      }),
    ]
  },
})

function initialGaps(doc: Node): DecorationSet {
  const gaps: Decoration[] = []
  const { paragraph, hardBreak } = doc.type.schema.nodes

  doc.forEach((node, pos) => {
    if (node.type !== paragraph) return

    const children = node.content.content
    const firstText = children.findIndex((child) => child.type !== hardBreak)
    let lastText = children.length - 1
    while (children[lastText]?.type === hardBreak) lastText--
    node.forEach((child, offset, index) => {
      if (index <= firstText || index >= lastText) return
      if (child.type !== hardBreak || children[index - 1]?.type !== hardBreak) {
        return
      }
      const start = pos + 1 + offset
      gaps.push(Decoration.node(start, start + child.nodeSize, {}))
    })
  })

  return DecorationSet.create(doc, gaps)
}

function paragraphLayout(doc: Node, gaps: DecorationSet): ParagraphLayout {
  if (gaps === DecorationSet.empty) return { gaps, lines: gaps }

  const { paragraph } = doc.type.schema.nodes
  const compact = new Set(gaps.find().map(({ from }) => from))
  const decorations: Decoration[] = []

  doc.forEach((node, pos) => {
    if (node.type !== paragraph) return

    const emptyLines = blankLinePositions(node, pos + 1)
    if (!emptyLines.some((line) => compact.has(line))) return

    const end = pos + node.nodeSize
    decorations.push(
      Decoration.node(pos, end, { class: 'chat-markdown-paragraph' }),
      Decoration.inline(pos + 1, end - 1, { class: 'chat-markdown-text' }),
    )
    for (const line of emptyLines) {
      if (!compact.has(line)) {
        decorations.push(Decoration.widget(line, createLineStrut))
      }
    }
  })

  return { gaps, lines: DecorationSet.create(doc, decorations) }
}

/** Finds each empty line, including the final one after a trailing break. */
function blankLinePositions(node: Node, start: number): number[] {
  const { hardBreak } = node.type.schema.nodes
  const positions: number[] = []
  let blank = true

  node.forEach((child, offset) => {
    const endsLine = child.type === hardBreak
    if (blank && endsLine) positions.push(start + offset)
    blank = endsLine
  })
  if (blank) positions.push(start + node.content.size)

  return positions
}

/** Gives an empty line the same line box as text. */
function createLineStrut(view: EditorView) {
  const span = view.dom.ownerDocument.createElement('span')

  span.className = 'chat-markdown-text select-none pointer-events-none'
  span.setAttribute('aria-hidden', 'true')
  span.textContent = '\u200B'

  return span
}
