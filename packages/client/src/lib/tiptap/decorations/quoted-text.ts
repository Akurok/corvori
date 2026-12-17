import { mergeRanges, stepChangedRanges } from '@/lib/tiptap/changed-ranges'
import { sourcePresentation } from '@/lib/tiptap/extensions/source-history'
import { Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

const key = new PluginKey<DecorationSet>('quotedText')

export const QuotedTextDecoration = Extension.create({
  name: 'quotedTextDecoration',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key,
        state: {
          init(_, { doc }) {
            return build(doc)
          },
          apply(tr, old) {
            if (!tr.docChanged) return old
            const mapped = old.map(tr.mapping, tr.doc)
            return tr.getMeta(sourcePresentation) ? mapped : updateChanged(tr, mapped)
          },
        },
        props: {
          decorations(state) {
            return key.getState(state)
          },
        },
      }),
    ]
  },
})

function build(doc: Node): DecorationSet {
  const decorations: Decoration[] = []
  doc.descendants((node, pos) => {
    if (!node.isBlock || !node.inlineContent) return
    collectBlockQuotes(node, pos, decorations)
    return false
  })
  return DecorationSet.create(doc, decorations)
}

function updateChanged(tr: Transaction, mapped: DecorationSet): DecorationSet {
  const toRemove: Decoration[] = []
  const toAdd: Decoration[] = []
  let lastPos = -1
  for (const range of mergeRanges(stepChangedRanges(tr), tr.doc.content.size, 1)) {
    tr.doc.nodesBetween(range.from, range.to, (node, pos) => {
      if (!node.isBlock || !node.inlineContent) return
      if (pos === lastPos) return false
      lastPos = pos
      toRemove.push(...mapped.find(pos, pos + node.nodeSize))
      collectBlockQuotes(node, pos, toAdd)
      return false
    })
  }
  const pruned = toRemove.length ? mapped.remove(toRemove) : mapped
  return toAdd.length ? pruned.add(tr.doc, toAdd) : pruned
}

function collectBlockQuotes(
  node: Node,
  pos: number,
  decorations: Decoration[],
): void {
  const straightPositions: number[] = []
  const curlyOpenPositions: number[] = []

  node.descendants((child, childPos) => {
    if (!child.isText || !child.text) return
    for (let i = 0; i < child.text.length; i++) {
      const ch = child.text[i]
      const absPos = pos + 1 + childPos + i
      if (ch === '"') {
        straightPositions.push(absPos)
      } else if (ch === '“') {
        curlyOpenPositions.push(absPos)
      } else if (ch === '”') {
        if (curlyOpenPositions.length > 0) {
          decorations.push(
            Decoration.inline(curlyOpenPositions.shift()!, absPos + 1, {
              class: 'quoted',
            }),
          )
        }
      }
    }
  })

  for (let i = 0; i + 1 < straightPositions.length; i += 2) {
    decorations.push(
      Decoration.inline(straightPositions[i], straightPositions[i + 1] + 1, {
        class: 'quoted',
      }),
    )
  }
}
