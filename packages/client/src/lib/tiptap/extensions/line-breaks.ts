import { openLineBlock } from '@/lib/tiptap/extensions/block-openers'
import { newlineKeepIndent } from '@/lib/tiptap/extensions/code-edit'
import { inTopLevelParagraph } from '@/lib/tiptap/lines'
import type { KeyboardShortcutCommand } from '@tiptap/core'
import { Extension } from '@tiptap/core'
import { Selection, TextSelection } from '@tiptap/pm/state'

/**
 * Makes a single Enter insert a line break rather than split the paragraph.
 * Pressing Enter twice still creates a paragraph break, and a line that opens
 * a block becomes that block instead (see {@link BlockOpeners}).
 * Shift+Enter mirrors the same behavior ({@linkcode HardBreakKeys}).
 */
export const LineBreaks = Extension.create({
  name: 'lineBreaks',
  // Below the interpreter (201) and code (200) handlers, above the base keymap
  priority: 150,

  addKeyboardShortcuts() {
    const newline: KeyboardShortcutCommand = ({ editor }) => {
      const { state } = editor
      const { $from, empty } = state.selection
      if (!empty || !inTopLevelParagraph($from)) return false

      if (openLineBlock(editor)) return true

      return editor.commands.setHardBreak()
    }

    return {
      Enter: newline,

      // Same handlers as normal Enter
      'Shift-Enter': ({ editor }) => {
        if (newlineKeepIndent(editor)) return true
        if (newline({ editor })) return true
        if (editor.state.schema.nodes.listItem) {
          if (editor.commands.splitListItem('listItem')) return true
        }
        return (
          editor.commands.newlineInCode()
          || editor.commands.createParagraphNear()
          || editor.commands.liftEmptyBlock()
          || editor.commands.splitBlock()
        )
      },

      Backspace: ({ editor }) => {
        const { state } = editor
        const { $from, empty } = state.selection
        if (!empty || !inTopLevelParagraph($from)) return false
        if ($from.parentOffset !== 0 || $from.index(0) === 0) return false

        const previous = state.doc.child($from.index(0) - 1)
        const start = $from.before()
        // Joining across a list boundary can move the empty line into the list. dprint-ignore
        if (previous.type.isInGroup('list') && $from.parent.content.size === 0) {
          return editor.commands.command(({ tr }) => {
            tr.delete(start, $from.after())
            tr.setSelection(Selection.near(tr.doc.resolve(start), -1))
            tr.scrollIntoView()
            return true
          })
        }

        // Keep one line break when joining prose paragraphs.
        if (previous.type.name !== 'paragraph' || previous.childCount === 0) {
          return false
        }

        const breakNode = state.schema.nodes.hardBreak
        if (!breakNode) return false

        return editor.commands.command(({ tr }) => {
          tr.replaceWith(start - 1, start + 1, breakNode.create())
          // Leave the caret after the break, where the line now starts
          tr.setSelection(TextSelection.create(tr.doc, start))
          return true
        })
      },
    }
  },
})
