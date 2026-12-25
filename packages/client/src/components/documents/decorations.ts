import { type Editor, Extension } from '@tiptap/core'
import { Plugin, PluginKey, Selection } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'
import { positionOf } from './synchronization'

export const cursors = new PluginKey<DecorationSet>('document-cursors')
export const writingPreview = new PluginKey<DecorationSet>('document-writing')
const passage = new PluginKey<DecorationSet>('document-passage')

/** Map each independent overlay through edits without changing the manuscript. */
function layer(key: PluginKey<DecorationSet>) {
  return new Plugin<DecorationSet>({
    key,
    state: {
      init: () => DecorationSet.empty,
      apply: (tr, prev) => tr.getMeta(key) ?? prev.map(tr.mapping, tr.doc),
    },
    props: { decorations: state => key.getState(state) },
  })
}

export const DocumentDecorations = Extension.create({
  name: 'documentDecorations',
  addProseMirrorPlugins: () => [writingPreview, cursors, passage].map(layer),
})

const timers = new WeakMap<Editor, number>()

/** Highlight the target through ProseMirror so a selection update retains it. */
export function revealPassage(editor: Editor, uid: string) {
  const { doc, tr } = editor.state
  const pos = positionOf(doc, uid, 0)
  if (pos === undefined) return
  const node = doc.nodeAt(pos)
  if (!node) return
  const mark = Decoration.node(pos, pos + node.nodeSize, { 'data-proposed': '' })
  tr.setMeta(passage, DecorationSet.create(doc, [mark]))
  tr.setSelection(Selection.near(doc.resolve(pos + (node.isLeaf ? 0 : 1))))
  editor.view.dispatch(tr.scrollIntoView())
  const block = editor.view.nodeDOM(pos)
  if (block instanceof HTMLElement) block.scrollIntoView({ block: 'center' })

  window.clearTimeout(timers.get(editor))
  timers.set(editor, window.setTimeout(() => {
    timers.delete(editor)
    if (!editor.isDestroyed) {
      editor.view.dispatch(editor.state.tr.setMeta(passage, DecorationSet.empty))
    }
  }, 3000))
}
