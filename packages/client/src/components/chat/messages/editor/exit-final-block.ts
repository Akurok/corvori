import { Extension } from '@tiptap/core'
import { Selection } from '@tiptap/pm/state'

/** Lets ArrowDown create a paragraph after the last line of a quote or table. */
export const ExitFinalBlock = Extension.create({
  name: 'exitFinalBlock',
  // Handle ArrowDown before the gap cursor takes it at the document end.
  priority: 110,

  addKeyboardShortcuts() {
    return {
      ArrowDown: ({ editor }) => {
        const { doc, selection } = editor.state
        const { $head, empty } = selection
        if (!empty || $head.depth < 2) return false
        if ($head.parent.type.spec.code) return false

        if ($head.after(1) !== doc.content.size) return false
        const type = $head.node(1).type.name
        if (type !== 'blockquote' && type !== 'table') return false

        const end = Selection.atEnd(doc)
        if (!end.$head.sameParent($head)) return false
        if (!editor.view.endOfTextblock('down')) return false

        return editor.chain()
          .insertDefaultBlock({ pos: doc.content.size })
          .scrollIntoView()
          .run()
      },
    }
  },
})
