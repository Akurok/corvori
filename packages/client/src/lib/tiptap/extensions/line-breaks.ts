import { openLineBlock } from '@/lib/tiptap/extensions/block-openers'
import { newlineKeepIndent } from '@/lib/tiptap/extensions/code-edit'
import { inTopLevelParagraph } from '@/lib/tiptap/lines'
import type { Editor, KeyboardShortcutCommand } from '@tiptap/core'
import { Extension } from '@tiptap/core'
import type { ResolvedPos } from '@tiptap/pm/model'
import { Selection, TextSelection } from '@tiptap/pm/state'

// Let the base keymap split blocks, including list items, and join on Backspace.
export const ParagraphBreaks = Extension.create({
  name: 'paragraphBreaks',
  priority: 170,
  addKeyboardShortcuts() {
    return {
      Enter: () => openLineBlock(this.editor),
      'Shift-Enter': () =>
        newlineKeepIndent(this.editor) || this.editor.commands.setHardBreak(),
    }
  },
})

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

      Backspace: backspaceAtLineBoundary,
    }
  },
})

const backspaceAtLineBoundary: KeyboardShortcutCommand = ({ editor }) => {
  const { $from, empty } = editor.state.selection
  if (!empty || $from.parentOffset !== 0) return false

  if (isEmptyTopLevelList($from)) {
    return editor.commands.liftListItem($from.node(2).type)
  }
  if (!inTopLevelParagraph($from) || $from.index(0) === 0) return false
  if ($from.parent.content.size === 0) {
    return removeEmptyParagraph(editor, $from)
  }

  return joinProseParagraphs(editor, $from)
}

/** Reduces the paragraph boundary to a line break when both lines have text. */
function joinProseParagraphs(editor: Editor, $from: ResolvedPos): boolean {
  const { state } = editor
  const previous = state.doc.child($from.index(0) - 1)
  if (previous.type.name !== 'paragraph' || previous.childCount === 0) {
    return false
  }

  const breakNode = state.schema.nodes.hardBreak
  if (!breakNode) return false

  const start = $from.before()
  return editor.commands.command(({ tr }) => {
    tr.replaceWith(start - 1, start + 1, breakNode.create())
    // Leave the caret after the break, where the line now starts.
    tr.setSelection(TextSelection.create(tr.doc, start))
    return true
  })
}

/** Checks whether the caret is in the only paragraph of a single empty item. */
function isEmptyTopLevelList($pos: ResolvedPos): boolean {
  if ($pos.depth !== 3 || $pos.parent.content.size !== 0) return false
  const list = $pos.node(1)
  const item = $pos.node(2)
  return list.type.isInGroup('list') && list.childCount === 1
    && item.childCount === 1
}

/** Deletes the blank line and returns the caret to the preceding block. */
function removeEmptyParagraph(editor: Editor, $from: ResolvedPos): boolean {
  const start = $from.before()
  return editor.commands.command(({ tr }) => {
    tr.delete(start, $from.after())
    tr.setSelection(Selection.near(tr.doc.resolve(start), -1))
    tr.scrollIntoView()
    return true
  })
}
