import { commandFilter } from '@/lib/command-filter'
import { codeLanguageOptions, findCodeLanguageOption, resolveCodeLanguage } from '@/lib/shiki/languages'
import { NodeViewContent, type NodeViewProps, NodeViewWrapper } from '@tiptap/react'
import { useEffect, useMemo, useState } from 'react'

import type { CodeBlockShikiOptions } from './code-block-shiki'
import { Combobox } from './combobox'

type LanguageOption = (typeof codeLanguageOptions)[number]

const autoLanguage: LanguageOption = {
  value: 'auto detect',
  label: 'Auto detect',
  aliases: [],
}

function filterLanguages(search: string, customLanguage: string) {
  const options = [autoLanguage, ...codeLanguageOptions]
  if (customLanguage) {
    options.splice(1, 0, { value: customLanguage, label: customLanguage, aliases: [] })
  }
  const query = search.trim().toLowerCase()
  if (!query) return options

  return options.map((option) => {
    const { value, label, aliases } = option
    const terms = [label, value, ...aliases]
    const exact = terms.some((term) => term.toLowerCase() === query)
    return { option, score: exact ? 1 : commandFilter(value, query, terms) }
  }).filter(({ score }) => score > 0)
    .sort((a, b) => b.score - a.score)
    .map(({ option }) => option)
}

const AUTO_DETECT_DEBOUNCE_MS = 150

/** Counts newline-delimited lines without allocating split substrings. */
function countLines(code: string): number {
  let count = 1
  for (let i = code.indexOf('\n'); i !== -1; i = code.indexOf('\n', i + 1)) {
    count++
  }
  return count
}

/** Builds a newline-joined gutter sequence for the given line count. */
function formatGutter(lineCount: number): string {
  const lines = new Array<number>(lineCount)
  for (let i = 0; i < lineCount; i++) lines[i] = i + 1
  return lines.join('\n')
}

export function CodeBlockNodeView(props: NodeViewProps) {
  const { node, extension } = props
  const { lineNumbers, showHeader } = extension.options as CodeBlockShikiOptions

  return (
    <NodeViewWrapper className='tiptap-code-block'>
      {showHeader && <CodeBlockLanguage {...props} />}
      <div className='tiptap-code-body'>
        {lineNumbers && <CodeGutter lineCount={countLines(node.textContent)} />}
        <pre className='shiki'>
          <NodeViewContent<'code'>
            as="code"
            spellCheck={false}
            style={{ whiteSpace: 'inherit' }}
          />
        </pre>
      </div>
    </NodeViewWrapper>
  )
}

function CodeGutter({ lineCount }: { lineCount: number }) {
  const numbers = useMemo(() => formatGutter(lineCount), [lineCount])
  return (
    <div className='tiptap-code-gutter' aria-hidden='true' contentEditable={false}>
      {numbers}
    </div>
  )
}

function CodeBlockLanguage({ node, editor, getPos, updateAttributes }: NodeViewProps) {
  const info: string = node.attrs.language ?? ''
  const [language = ''] = info.trim().split(/\s+/)
  const text = node.textContent
  const [detected, setDetected] = useState(() =>
    language ? '' : resolveCodeLanguage(text)
  )

  useEffect(() => {
    if (language || !text.trim()) return
    const timer = setTimeout(
      () => setDetected(resolveCodeLanguage(text)),
      detected ? AUTO_DETECT_DEBOUNCE_MS : 0,
    )
    return () => clearTimeout(timer)
  }, [detected, language, text])

  const resolved = language || (!text.trim() ? 'text' : detected || 'text')
  const option = findCodeLanguageOption(resolved)
  const label = option?.label ?? resolved
  const selected = language ? option?.value ?? language : autoLanguage.value
  const customLanguage = option ? '' : language

  const changeLanguage = (next: string) => {
    if (next !== selected) {
      const suffix = info.trim().slice(language.length)
      updateAttributes({ language: next === autoLanguage.value ? null : next + suffix })
    }
    const pos = getPos()
    if (typeof pos === 'number') {
      editor.commands.focus(pos + 1 + node.content.size)
    }
  }

  return (
    <div className='tiptap-code-header' contentEditable={false}>
      <Combobox
        value={selected}
        onValueChange={changeLanguage}
        noDeselect
      >
        <Combobox.Trigger
          aria-label='Code block language'
          disabled={!editor.isEditable}
          variant='stealth'
          size='sm'
          className='text-muted-foreground h-6 w-auto px-2 text-xs'
        >
          <Combobox.DisplayValue label={language ? label : `Auto · ${label}`} />
        </Combobox.Trigger>
        <Combobox.Content
          shouldFilter={false}
          className='max-h-(--available-height) w-56 *:data-[slot=command]:min-h-0'
        >
          <CodeLanguageOptions customLanguage={customLanguage} />
        </Combobox.Content>
      </Combobox>
    </div>
  )
}

function CodeLanguageOptions({ customLanguage }: { customLanguage: string }) {
  const [search, setSearch] = useState('')
  const options = filterLanguages(search, customLanguage)

  return (
    <>
      <Combobox.Search
        aria-label='Search languages'
        placeholder='Search languages…'
        onValueChange={setSearch}
      />
      <Combobox.List label='Languages' className='max-h-52 min-h-0 overscroll-contain'>
        <Combobox.Empty>No languages found.</Combobox.Empty>
        {options.map(({ value, label }) => (
          <Combobox.Item key={value} value={value}>{label}</Combobox.Item>
        ))}
      </Combobox.List>
    </>
  )
}
