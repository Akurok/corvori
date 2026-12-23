import { mergeRanges, stepChangedRanges } from '@/lib/tiptap/changed-ranges'
import { sourcePresentation } from '@/lib/tiptap/extensions/source-history'
import { findMentions } from '@cv/core/mentions/parse'
import { Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

const mentionKey = new PluginKey<DecorationSet>('mention')

export const MentionDecoration = Extension.create({
  name: 'mentionDecoration',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: mentionKey,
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
            return mentionKey.getState(state)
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
    collectBlockMentions(node, pos, decorations)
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
      collectBlockMentions(node, pos, toAdd)
      return false
    })
  }
  const pruned = toRemove.length ? mapped.remove(toRemove) : mapped
  return toAdd.length ? pruned.add(tr.doc, toAdd) : pruned
}

function collectBlockMentions(
  node: Node,
  pos: number,
  decorations: Decoration[],
): void {
  node.descendants((child, childPos) => {
    if (!child.isText || !child.text) return
    const base = pos + 1 + childPos
    for (const match of findMentions(child.text)) {
      decorations.push(
        Decoration.inline(base + match.start, base + match.end, {
          class: 'mention',
        }),
      )
    }
  })
}
