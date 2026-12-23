import { serializeSliceToMarkdown } from '@/lib/tiptap/serialize'
import { Extension } from '@tiptap/core'
import { Plugin, PluginKey } from '@tiptap/pm/state'

const clipboardKey = new PluginKey('markdownClipboard')

/**
 * Copies the selection as markdown instead of the plain text ProseMirror would
 * strip it down to, keeping formatting and literal html on the clipboard.
 */
export const MarkdownClipboard = Extension.create({
  name: 'markdownClipboard',

  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: clipboardKey,
        props: {
          clipboardTextSerializer: (slice) =>
            serializeSliceToMarkdown(this.editor, slice),
        },
      }),
    ]
  },
})
