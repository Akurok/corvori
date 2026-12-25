import { openLineBlock } from '@/lib/tiptap/extensions/block-openers'
import { collapseShownMarkdownSource } from '@/lib/tiptap/extensions/inline-source'
import { Extension } from '@tiptap/core'

/** Split blocks unless the editor uses Shift+Enter for a soft break. */
export const BlockNewline = Extension.create({
  name: 'blockNewline',
  addOptions: () => ({ paragraphs: false }),
  // Below the interpreter and code handlers, above the base keymap.
  priority: 150,

  addKeyboardShortcuts() {
    const newline = () => {
      const { editor } = this
      if (openLineBlock(editor)) return true
      const { state } = editor
      const { $from, empty } = state.selection
      const exitQuote = empty && !$from.parent.content.size
        && editor.isActive('blockquote')

      return editor.chain().command(collapseShownMarkdownSource).first(({ commands }) => [
        () => Boolean(state.schema.nodes.listItem) && commands.splitListItem('listItem'),
        () => exitQuote && commands.lift('blockquote'),
        () => commands.newlineInCode(),
        () => commands.createParagraphNear(),
        () => commands.liftEmptyBlock(),
        () => commands.splitBlock({ keepMarks: true }),
      ]).run()
    }
    return {
      Enter: newline,
      'Shift-Enter': this.options.paragraphs
        ? () => this.editor.commands.setHardBreak()
        : newline,
      Backspace: ({ editor }) => {
        const { $from, empty } = editor.state.selection
        if (!empty || $from.depth !== 3 || $from.parent.content.size) return false
        const list = $from.node(1)
        const item = $from.node(2)
        if (!list.type.isInGroup('list') || list.childCount !== 1) return false
        return item.childCount === 1 && editor.commands.liftListItem(item.type)
      },
    }
  },
})
