import { CodeBlock, type CodeBlockOptions } from '@tiptap/extension-code-block'
import { ReactNodeViewRenderer } from '@tiptap/react'
import type { HighlighterCore } from 'shiki/core'

import { codeBlockHighlight } from './code-block-highlight'
import { CodeBlockNodeView } from './code-block-node-view'

export type CodeBlockHighlighter =
  | HighlighterCore
  | Promise<HighlighterCore>
  | (() => Promise<HighlighterCore>)

export type CodeBlockShikiOptions = CodeBlockOptions & {
  highlighter: CodeBlockHighlighter | null
  themes: { light: string; dark: string } | null
  debounce: number
  lineNumbers: boolean
  showHeader: boolean
}

export const CodeBlockShiki = CodeBlock.extend<CodeBlockShikiOptions>({
  addOptions() {
    return {
      ...this.parent!(),
      highlighter: null,
      themes: null,
      debounce: 80,
      lineNumbers: false,
      showHeader: false,
    }
  },

  addNodeView() {
    return ReactNodeViewRenderer(CodeBlockNodeView)
  },

  addProseMirrorPlugins() {
    return [...this.parent?.() ?? [], codeBlockHighlight(this.options)]
  },

  renderMarkdown(node, helpers) {
    const code = helpers.renderChildren(node.content ?? [])
    const runs = code.match(/^ *`{3,}/gm) ?? []
    const length = Math.max(2, ...runs.map((run) => run.trimStart().length))
    const fence = '`'.repeat(length + 1)
    return [fence + (node.attrs?.language ?? ''), code, fence].join('\n')
  },
})
