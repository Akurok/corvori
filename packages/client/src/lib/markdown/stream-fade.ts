import type { TextDisplay } from '@/hooks/chat/smoothed-text'
import type { Root } from 'hast'
import { EXIT, visit } from 'unist-util-visit'

type Options = TextDisplay & { offset: number }

declare module 'hast' {
  interface ElementData {
    streamFade?: Options
  }
}

/** Decorate matching prose after Markdown parsing, leaving code and math intact. */
export function rehypeStreamFade({ text, reveals, offset }: Options) {
  return (tree: Root) => {
    if (!reveals.length) return
    const first = reveals[0].from - offset
    let end = text.length
    visit(tree, 'text', (node, index, parent) => {
      if (end <= first) return EXIT
      if (index == null || parent?.type !== 'element') return
      if (parent.tagName === 'code' || parent.tagName === 'pre') return
      if (!node.value.trim()) return

      // Quote and mention plugins can split a leaf and discard source positions.
      const start = node.position?.start.offset
      const indexInSource = start ?? text.lastIndexOf(node.value, end - node.value.length)
      if (indexInSource < 0 || indexInSource + node.value.length > end) return
      end = indexInSource
      if (end + node.value.length <= first) return EXIT
      if (!text.startsWith(node.value, end)) return

      parent.children[index] = {
        type: 'element',
        tagName: 'md-stream-text',
        properties: {},
        data: {
          position: {},
          streamFade: { text: node.value, reveals, offset: offset + end },
        },
        children: [node],
      }
    }, true)
  }
}
