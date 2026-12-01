import { isSourceFormat, parseSourceMark } from '@/lib/tiptap/inline-source'
import { sourceFormatCommand } from '@/lib/tiptap/source-commands'
import { sourceHeading } from '@/lib/tiptap/source-headings'
import { parseLinkSource } from '@/lib/tiptap/source-links'
import type { Mark, Node } from '@tiptap/core'
import { StarterKit } from '@tiptap/starter-kit'
import type { StarterKitOptions } from '@tiptap/starter-kit'

/** Keeps StarterKit's inline Markdown editable as source. */
export const LineStarterKit = StarterKit.extend<
  StarterKitOptions & { sourceLinks?: boolean }
>({
  addExtensions() {
    return (this.parent?.() ?? []).map((extension) => {
      if (extension.name === 'heading') return sourceHeading(extension as Node)
      if (extension.type !== 'mark') return extension
      if (extension.name === 'link' && this.options.sourceLinks) {
        return (extension as Mark).extend({
          parseMarkdown: parseLinkSource,
          addPasteRules: () => [],
        })
      }
      if (!isSourceFormat(extension.name)) return extension
      return sourceMark(extension as Mark)
    })
  },
})

/** Retains native mark schemas for HTML imports and older JSON drafts. */
function sourceMark(extension: Mark): Mark {
  const name = extension.name
  if (!isSourceFormat(name)) return extension
  const suffix = name[0].toUpperCase() + name.slice(1)
  return extension.extend({
    exitable: false,
    parseMarkdown: parseSourceMark,
    addInputRules: () => [],
    addPasteRules: () => [],
    addCommands() {
      return {
        [`set${suffix}`]: () => sourceFormatCommand(name, 'set'),
        [`toggle${suffix}`]: () => sourceFormatCommand(name),
        [`unset${suffix}`]: () => sourceFormatCommand(name, 'unset'),
      }
    },
  })
}
