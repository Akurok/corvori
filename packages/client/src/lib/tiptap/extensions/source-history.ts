import { Extension } from '@tiptap/core'
import { closeHistory, history, redo, redoDepth, undo, undoDepth } from '@tiptap/pm/history'
import type { Node } from '@tiptap/pm/model'
import { type EditorState, Plugin, PluginKey, type Transaction } from '@tiptap/pm/state'
import { type Step, StepMap } from '@tiptap/pm/transform'

export const sourcePresentation = 'markdownSourcePresentation'

type HistoryDirection = 'undo' | 'redo'
type Replay = { edit: Transaction } | { direction: HistoryDirection }
type Presentation = { base: Node; inverse: readonly Step[] }
const historyRequest = 'markdownSourceHistoryRequest'
const replayKey = new PluginKey<Presentation | null>('markdownSourceReplay')
const restoreKey = new PluginKey('markdownSourceRestore')

function invert(tr: Transaction) {
  return tr.steps.map((step, index) => step.invert(tr.docs[index])).reverse()
}

/** Keeps delimiter-only changes out of history and replays edits on its document. */
export const SourceHistory = Extension.create({
  name: 'markdownSourceHistory',
  priority: 200,

  addCommands() {
    return {
      undo: () => ({ state, tr }) => {
        if (!undoDepth(state)) return false
        tr.setMeta(historyRequest, 'undo')
        return true
      },
      redo: () => ({ state, tr }) => {
        if (!redoDepth(state)) return false
        tr.setMeta(historyRequest, 'redo')
        return true
      },
    }
  },

  addKeyboardShortcuts() {
    return {
      'Mod-z': () => this.editor.commands.undo(),
      'Mod-Shift-z': () => this.editor.commands.redo(),
      'Mod-y': () => this.editor.commands.redo(),
    }
  },

  dispatchTransaction({ transaction, next }) {
    const { state } = this.editor
    const direction = transaction.getMeta(historyRequest) as HistoryDirection | undefined
    const pending = replayKey.getState(state)
    if (direction || (pending && transaction.docChanged)) {
      const request: Replay = direction ? { direction } : { edit: transaction }
      next(state.tr.setMeta(replayKey, request)
        .setMeta('preventUpdate', transaction.getMeta('preventUpdate')))
      return
    }

    if (!transaction.docChanged) transaction.setMeta('preventUpdate', true)
    next(transaction)
  },

  addProseMirrorPlugins() {
    const plugin = history()
    const field = plugin.spec.state!
    const apply = field.apply
    field.apply = function (tr, value, old, state) {
      return tr.getMeta(sourcePresentation) ? value : apply.call(this, tr, value, old, state)
    }

    return [
      plugin,
      new Plugin<Presentation | null>({
        key: replayKey,
        state: {
          init: () => null,
          apply(tr, previous) {
            if (tr.getMeta(restoreKey)) return null
            if (!tr.docChanged) return previous
            if (!tr.getMeta(sourcePresentation)) return null
            const base = previous?.base ?? tr.before
            if (tr.doc.eq(base)) return null
            return { base, inverse: [...invert(tr), ...previous?.inverse ?? []] }
          },
        },
        appendTransaction([root], _, state) {
          if (!root?.getMeta(replayKey)) return null
          const tr = state.tr
          for (const step of replayKey.getState(state)?.inverse ?? []) tr.step(step)
          return tr.setMeta(restoreKey, true).setMeta(sourcePresentation, true)
        },
        props: {
          handleDOMEvents: {
            beforeinput: (_, event) => {
              if (event.inputType !== 'historyUndo' && event.inputType !== 'historyRedo') return false
              const command = event.inputType === 'historyUndo' ? 'undo' : 'redo'
              event.preventDefault()
              this.editor.commands[command]()
              return true
            },
          },
        },
      }),
      new Plugin({
        appendTransaction(transactions, _, state) {
          const root = transactions.find((tr) => tr.getMeta(replayKey))
          const request = root?.getMeta(replayKey) as Replay | undefined
          const restore = transactions.find((tr) => tr.getMeta(restoreKey))
          if (!request || !restore) return null
          if ('edit' in request) return replayEdit(state, restore, request.edit)
          let result: Transaction | null = null
          const command = request.direction === 'undo' ? undo : redo
          command(state, (tr) => { result = tr })
          return result
        },
      }),
    ]
  },
})

/** Restores the edit's coordinates before applying its original steps and metadata. */
function replayEdit(state: EditorState, restore: Transaction, edit: Transaction) {
  const tr = state.tr
  for (const step of invert(restore)) tr.step(step)
  for (const step of edit.steps) tr.step(step)
  tr.setSelection(edit.selection.map(tr.doc, StepMap.empty)).setTime(edit.time)
  if (edit.storedMarksSet) tr.setStoredMarks(edit.storedMarks)
  if (edit.scrolledIntoView) tr.scrollIntoView()
  // ProseMirror has no public metadata iterator.
  type WithMeta = { meta: Record<string, unknown> }
  Object.assign((tr as unknown as WithMeta).meta, (edit as unknown as WithMeta).meta)
  return closeHistory(tr)
}
