import type { Editor, EditorEvents } from '@tiptap/core'
import { closeHistory } from '@tiptap/pm/history'

/** Keeps a captured range attached to its text while the writer works elsewhere. */
export function writingTarget(editor: Editor) {
  let { from, to } = editor.state.selection
  const slice = editor.state.doc.slice(from, to)
  const insertion = from === to
  let stale = false

  function track({ transaction, appendedTransactions }: EditorEvents['transaction']) {
    for (const tr of [transaction, ...appendedTransactions]) {
      if (!tr.docChanged) continue
      const start = tr.mapping.mapResult(from, 1)
      const end = tr.mapping.mapResult(to, -1)
      from = start.pos
      to = end.pos
      if (
        start.deleted || end.deleted || from > to
        || (insertion && from !== to)
      ) stale = true
    }
  }

  let tracking = false
  function attach() {
    if (tracking) return
    editor.on('transaction', track)
    tracking = true
  }
  function release() {
    editor.off('transaction', track)
    tracking = false
  }
  attach()
  return {
    attach,
    release,
    range() {
      if (stale || editor.isDestroyed || !slice.eq(editor.state.doc.slice(from, to))) {
        throw new Error('This passage changed. Select it again.')
      }
      return { from, to }
    },
    replace(text: string) {
      const range = this.range()
      release()
      editor.view.dispatch(closeHistory(editor.state.tr))
      if (
        !text.includes('\n')
        && editor.state.doc.resolve(range.from).sameParent(
          editor.state.doc.resolve(range.to),
        )
      ) {
        editor.view.dispatch(editor.state.tr.insertText(text, range.from, range.to))
        editor.commands.focus()
      } else {
        editor.chain().insertContentAt(range, text, { contentType: 'markdown' }).focus()
          .run()
      }
      editor.view.dispatch(closeHistory(editor.state.tr))
    },
  }
}
