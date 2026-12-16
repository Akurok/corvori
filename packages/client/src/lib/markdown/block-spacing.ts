import type { Root } from 'hast'

const isHeading = (tag: string) => /^h[1-6]$/.test(tag)

/** Records which supported block pairs have no blank line between them. */
export function rehypeBlockSpacing() {
  return (tree: Root) => {
    const blocks = tree.children.filter(child => child.type === 'element')
    for (let index = 1; index < blocks.length; index++) {
      const previous = blocks[index - 1]
      const block = blocks[index]
      const end = previous.position?.end.line
      if (end === undefined || block.position?.start.line !== end + 1) continue
      if (keepsSourceSpacing(previous.tagName, block.tagName)) {
        block.properties.dataMarkdownNoBlankLine = ''
      }
    }
  }
}

function keepsSourceSpacing(before: string, after: string) {
  if (before === 'p') return isHeading(after) || after === 'ul' || after === 'ol'
  return isHeading(before) && after === 'p'
}
