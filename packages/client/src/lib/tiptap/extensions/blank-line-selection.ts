import { Extension } from '@tiptap/core'
import { type EditorState, Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

/** Marks blank paragraphs whose terminating break is included in the selection. */
export const BlankLineSelection = Extension.create({
  name: 'blankLineSelection',

  addProseMirrorPlugins() {
    return [
      new Plugin<DecorationSet>({
        state: {
          init: (_, state) => selectedBlankLines(state),
          apply: (tr, decorations, prev, state) =>
            tr.docChanged || !state.selection.eq(prev.selection)
              ? selectedBlankLines(state)
              : decorations,
        },
        props: {
          decorations(state) {
            return this.getState(state)
          },
        },
      }),
    ]
  },
})

function selectedBlankLines({ doc, selection }: EditorState): DecorationSet {
  if (selection.empty || !selection.visible) return DecorationSet.empty

  const decorations: Decoration[] = []
  for (const { $from, $to } of selection.ranges) {
    doc.nodesBetween($from.pos, $to.pos, (node, pos) => {
      if (node.type.name !== 'paragraph' || node.content.size !== 0) return
      const caret = pos + 1
      if (caret >= $from.pos && caret < $to.pos) {
        decorations.push(Decoration.node(pos, pos + node.nodeSize, {
          class: 'tiptap-selected-blank-line',
        }))
      }
    })
  }
  return DecorationSet.create(doc, decorations)
}
