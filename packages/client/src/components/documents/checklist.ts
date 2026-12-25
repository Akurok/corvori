import { inTopLevelParagraph } from '@/lib/tiptap/lines'
import { type Editor, Extension } from '@tiptap/core'
import type { Node } from '@tiptap/pm/model'
import { Plugin } from '@tiptap/pm/state'
import { Decoration, DecorationSet } from '@tiptap/pm/view'

export const uncheckedTask = { type: 'text', text: '[ ] ' }
const markerSize = uncheckedTask.text.length

function taskMarker(node: Node) {
  if (node.type.name !== 'paragraph') return
  return /^\[([ xX])\] /.exec(node.firstChild?.text ?? '')
}

/** Continue a task as an unchecked sibling, or exit an empty checklist item. */
function nextTask(editor: Editor) {
  const { $from, empty } = editor.state.selection
  if (!empty || !inTopLevelParagraph($from) || !taskMarker($from.parent)) return false
  if ($from.parent.content.size === markerSize) {
    return editor.commands.deleteRange({ from: $from.start(), to: $from.end() })
  }
  if ($from.parentOffset < markerSize) return false
  return editor.chain().splitBlock().insertContent(uncheckedTask).run()
}

function checkbox(pos: number, checked: boolean) {
  return Decoration.widget(pos, view => {
    const input = document.createElement('input')
    input.type = 'checkbox'
    input.checked = checked
    input.setAttribute('aria-label', 'Complete task')
    input.onchange = () => {
      const value = input.checked ? 'x' : ' '
      view.dispatch(view.state.tr.insertText(value, pos + 1, pos + 2))
    }
    return input
  }, { side: -1 })
}

export const DocumentChecklist = Extension.create({
  name: 'documentChecklist',
  priority: 175,
  addKeyboardShortcuts() {
    return { Enter: () => nextTask(this.editor) }
  },
  addProseMirrorPlugins() {
    return [new Plugin({
      props: {
        decorations({ doc }) {
          const result: Decoration[] = []
          doc.forEach((node, pos) => {
            const match = taskMarker(node)
            if (!match) return
            const start = pos + 1
            result.push(Decoration.inline(start, start + markerSize, {
              class: 'document-task-source',
            }))
            result.push(checkbox(start, match[1] !== ' '))
          })
          return DecorationSet.create(doc, result)
        },
      },
    })]
  },
})
