import { Markdown } from '@/lib/tiptap/extensions/markdown'
import { linkLabelRange, linkSourceSuffix } from '@/lib/tiptap/source-links'
import { Extension, type JSONContent, type MarkdownToken } from '@tiptap/core'
import type { MarkdownManager } from '@tiptap/markdown'

type InlineParser = {
  parseInlineTokens: (tokens: MarkdownToken[]) => JSONContent[]
}

/** Preserves escapes so a literal asterisk cannot become formatting after reopening. */
function preserveEscapes(manager: MarkdownManager): void {
  const parser = manager as unknown as InlineParser
  const parse = parser.parseInlineTokens
  parser.parseInlineTokens = function(tokens) {
    return parse.call(
      this,
      tokens.map((token) =>
        token.type === 'escape'
          ? { ...token, type: 'text', text: token.raw }
          : token
      ),
    )
  }
}

/** Keeps image URLs and titles as editable Markdown without loading them. */
export const ImageSource = Extension.create({
  name: 'imageSource',
  markdownTokenName: 'image',
  parseMarkdown(token) {
    const raw = token.raw ?? ''
    if (linkLabelRange({ ...token, raw: raw.slice(1) })) {
      return { type: 'text', text: raw }
    }

    // Reference definitions are outside the editor's block model.
    const label = (token.text ?? '').replace(/[[\]]/g, '\\$&')
    return {
      type: 'text',
      text: '![' + label + linkSourceSuffix(token.href, token.title),
    }
  },
})

/** Keeps editable inline source in the shared Markdown editors. */
export const SourceMarkdown = Markdown.extend({
  onBeforeCreate(event) {
    const { content, contentType } = this.editor.options
    const parseMarkdown = typeof content === 'string' && contentType === 'markdown'
    // Skip the parent's initial parse so our instance-level escape handling runs once
    if (parseMarkdown) this.editor.options.contentType = undefined
    try {
      this.parent?.(event)
    } finally {
      if (parseMarkdown) this.editor.options.contentType = contentType
    }
    const manager = this.editor.markdown
    if (!manager) return
    preserveEscapes(manager)
    if (parseMarkdown) {
      const parsed = content ? manager.parse(content) : null
      this.editor.options.content = parsed?.content?.length ? parsed : ''
    }
  },
})
