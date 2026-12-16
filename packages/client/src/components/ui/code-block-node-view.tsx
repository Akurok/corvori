import { codeLanguageOptions, resolveCodeLanguage } from '@/lib/shiki/core'
import {
  NodeViewContent,
  type NodeViewProps,
  NodeViewWrapper,
} from '@tiptap/react'
import { useMemo } from 'react'

import type { CodeBlockShikiOptions } from './code-block-shiki'

export function CodeBlockNodeView(props: NodeViewProps) {
  const { node, extension } = props
  const { lineNumbers, showHeader } = extension.options as CodeBlockShikiOptions

  return (
    <NodeViewWrapper className="tiptap-code-block">
      {showHeader && <CodeBlockLanguage {...props} />}
      <div className="tiptap-code-body">
        {lineNumbers && <CodeGutter code={node.textContent} />}
        <pre className="shiki">
          <NodeViewContent<'code'> as="code" spellCheck={false} />
        </pre>
      </div>
    </NodeViewWrapper>
  )
}

function CodeGutter({ code }: { code: string }) {
  const numbers = useMemo(() => code.split('\n').map((_, index) => index + 1).join('\n'), [code])
  return (
    <div className="tiptap-code-gutter" aria-hidden="true" contentEditable={false}>
      {numbers}
    </div>
  )
}

function CodeBlockLanguage({ node, editor, getPos, updateAttributes }: NodeViewProps) {
  const info: string = node.attrs.language ?? ''
  const [language = ''] = info.trim().split(/\s+/)
  const text = node.textContent
  const resolved = useMemo(() => resolveCodeLanguage(text, language), [text, language])

  const changeLanguage = (next: string) => {
    const suffix = info.trim().slice(language.length)
    updateAttributes({ language: next ? next + suffix : null })
    const pos = getPos()
    if (typeof pos === 'number') {
      editor.commands.focus(pos + 1 + node.content.size)
    }
  }

  return (
    <div className="tiptap-code-header" contentEditable={false}>
      <select aria-label="Code block language" value={language} disabled={!editor.isEditable}
        onChange={(event) => changeLanguage(event.currentTarget.value)}>
        <option value="">{resolved === 'text' ? 'Auto · Plain text' : `Auto · ${resolved}`}</option>
        <option value="text">Plain text</option>
        {language && language !== 'text' && !codeLanguageOptions.includes(language) && (
          <option value={language}>{language}</option>
        )}
        {codeLanguageOptions.map((option) => (
          <option key={option} value={option}>{option}</option>
        ))}
      </select>
    </div>
  )
}
