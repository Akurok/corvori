/// <reference types="bun-types" />
import { Markdown } from '@/lib/tiptap/extensions/markdown'
import {
  serializeDocumentToMarkdown,
  serializeSliceToMarkdown,
} from '@/lib/tiptap/serialize'
import type { JSONContent } from '@tiptap/core'
import { DOMParser } from '@tiptap/pm/model'
import { Editor } from '@tiptap/react'
import { StarterKit } from '@tiptap/starter-kit'
import { afterEach, describe, expect, test } from 'bun:test'
import { setupDom } from '~/tests/setup/dom'

setupDom()

let editor: Editor | undefined

/** Loads markdown the way the editors do, through `contentType: 'markdown'`. */
function open(markdown: string): Editor {
  editor = new Editor({
    extensions: [StarterKit, Markdown],
    content: markdown,
    contentType: 'markdown',
  })
  return editor
}

/**
 * Reloads the document from the editor DOM, which is what ProseMirror does to
 * every block the user edits. `linebreakReplacement` turns each newline it
 * finds there into a hard break node.
 */
function reopenFromDom(source: Editor): Editor {
  const parsed = DOMParser.fromSchema(source.schema).parse(source.view.dom, {
    preserveWhitespace: true,
  })
  const content = parsed.toJSON() as JSONContent
  source.destroy()
  editor = new Editor({ extensions: [StarterKit, Markdown], content })
  return editor
}

afterEach(() => {
  editor?.destroy()
  editor = undefined
})

const roundTrip = (markdown: string) =>
  serializeDocumentToMarkdown(open(markdown))

describe('editor markdown serialization', () => {
  test('keeps angle brackets and ampersands literal', () => {
    expect(roundTrip('Use <system-reminder> tags & keep 1 < 2')).toBe(
      'Use <system-reminder> tags & keep 1 < 2',
    )
  })

  test('does not backslash-escape markdown punctuation', () => {
    expect(roundTrip('Fix the run_id in items[0]')).toBe(
      'Fix the run_id in items[0]',
    )
    expect(roundTrip('Glob: packages/**/*.ts and ~/.config')).toBe(
      'Glob: packages/**/*.ts and ~/.config',
    )
    expect(roundTrip('C:\\Users\\me')).toBe('C:\\Users\\me')
  })

  test('leaves code untouched', () => {
    expect(roundTrip('inline `a < b & c` here')).toBe('inline `a < b & c` here')
    expect(roundTrip('```ts\nconst a: Array<number> = []\n```')).toBe(
      '```ts\nconst a: Array<number> = []\n```',
    )
  })

  test('preserves emphasis marks', () => {
    expect(roundTrip('**bold** and *italic*')).toBe('**bold** and *italic*')
  })

  test('preserves host-independent attachment links', () => {
    const link = '[📎 notes.txt](attachment:token/notes.txt)'
    expect(roundTrip(link)).toBe(link)
  })

  test('is stable across repeated edits', () => {
    const once = roundTrip('Use <system-reminder> for run_id')
    expect(roundTrip(once)).toBe(once)
  })
})

describe('editor markdown html', () => {
  test('keeps undeclared custom elements and their content', () => {
    const source = '<example>\nLorem ipsum\n</example>'
    expect(roundTrip(source)).toBe(source)
  })

  test('keeps inline custom elements', () => {
    expect(roundTrip('Wrap it in <system-reminder> tags')).toBe(
      'Wrap it in <system-reminder> tags',
    )
  })

  // Standard html used to be absorbed into the schema, which dropped every
  // attribute with it. `HtmlDecoration` renders it instead, so the source is
  // what gets stored.
  test('keeps standard html literal', () => {
    expect(roundTrip('a <strong>bold</strong> word')).toBe(
      'a <strong>bold</strong> word',
    )
  })

  test('keeps styled block html literal', () => {
    const source = '<div style="background:green">🎉 Cool 🎉</div>'
    expect(roundTrip(source)).toBe(source)
  })

  test('keeps a multi-line html block literal', () => {
    const source = '<div>\n<b>x</b>\n</div>'
    expect(roundTrip(source)).toBe(source)
    expect(serializeDocumentToMarkdown(reopenFromDom(open(source)))).toBe(
      source,
    )
  })

  test('keeps void tags literal', () => {
    expect(roundTrip('line<br>break')).toBe('line<br>break')
    expect(roundTrip('an <img src="a.png"> image')).toBe(
      'an <img src="a.png"> image',
    )
  })
})

describe('editor markdown block spacing', () => {
  const blocks = [
    '<example>',
    'Lorem ipsum',
    '</example>',
    '',
    '<example>',
    'consectetur',
    '</example>',
  ].join('\n')

  test('document serialization keeps blank lines between blocks', () => {
    expect(roundTrip(blocks)).toBe(blocks)
    expect(roundTrip('# Head\n\ntext\n\n- one\n- two')).toBe(
      '# Head\n\ntext\n\n- one\n- two',
    )
  })

  test('document serialization keeps single newlines single', () => {
    expect(roundTrip('first line\nsecond line')).toBe('first line\nsecond line')
  })

  test('keeps prose directly beside a heading on either side', () => {
    const source = 'Intro\n## Heading\nBody'
    expect(roundTrip(source)).toBe(source)
  })

  test('keeps the separator required to end a literal HTML block before a heading', () => {
    const source = '<div>\nHello\n</div>\n\n## Heading'
    const e = open(source)
    const { children } = e.state.doc
    const headingIndex = children.findIndex((node) => node.type.name === 'heading')
    const blank = children[headingIndex - 1]
    const headingStart = children.slice(0, headingIndex)
      .reduce((pos, node) => pos + node.nodeSize, 0)
    expect(blank.textContent).toBe('')
    e.commands.deleteRange({ from: headingStart - blank.nodeSize, to: headingStart })

    expect(e.state.doc.child(headingIndex - 1).type.name).toBe('heading')
    expect(serializeDocumentToMarkdown(e)).toBe(source)
  })

  test('keeps a list directly below a paragraph', () => {
    expect(roundTrip('Intro\n- one\n- two')).toBe('Intro\n- one\n- two')
    expect(roundTrip('Intro\n1. one\n2. two')).toBe('Intro\n1. one\n2. two')
  })

  test('keeps the separator required for a list starting above 1', () => {
    const source = 'Intro\n\n3. three'
    editor = open(source)
    const start = editor.state.doc.child(0).nodeSize
    const end = start + editor.state.doc.child(1).nodeSize
    editor.commands.deleteRange({ from: start, to: end })
    expect(editor.state.doc.child(1).type.name).toBe('orderedList')
    expect(serializeDocumentToMarkdown(editor)).toBe(source)
  })

  test('an unprefixed line ends the quote at the corresponding depth', () => {
    const e = open('> > Inner\n> Outer\nOutside\n> Another quote')
    const doc = e.state.doc

    expect(doc.firstChild?.firstChild?.type.name).toBe('blockquote')
    expect(doc.firstChild?.firstChild?.textContent).toBe('Inner')
    expect(doc.firstChild?.lastChild?.textContent).toBe('Outer')
    expect(doc.child(2).type.name).toBe('paragraph')
    expect(doc.child(2).textContent).toBe('Outside')
    expect(doc.lastChild?.textContent).toBe('Another quote')
  })

  test('line prefixes inside fenced code remain literal', () => {
    const source = '```text\n> Literal marker\nAnother code line\n```'
    expect(roundTrip(source)).toBe(source)
  })

  // marked absorbs the blank line after a tag or heading into that token's own
  // `raw`, so it reached the parser with nothing left to rebuild it from.
  test('keeps the blank line that follows a block-level tag', () => {
    expect(roundTrip('<tag1>\n\n<tag2>')).toBe('<tag1>\n\n<tag2>')
    expect(roundTrip('<tag1>\n\ntest\n\n<tag2>')).toBe(
      '<tag1>\n\ntest\n\n<tag2>',
    )
    expect(roundTrip('# Head\n\ntext')).toBe('# Head\n\ntext')
  })

  test('keeps a deliberate empty line after a block-level tag', () => {
    expect(roundTrip('<tag1>\n\n\n\ntest')).toBe('<tag1>\n\n\n\ntest')
    expect(roundTrip('a\n\n\n\nb')).toBe('a\n\n\n\nb')
  })


})

describe('editor interpreter directives', () => {
  test('an eval block round-trips as plain text', () => {
    const source = ['#eval', "return getVar('x')", '#end'].join('\n')
    expect(roundTrip(source)).toBe(source)
  })

  test('preserves indentation inside an eval block', () => {
    const source = ['#eval', 'if (x) {', '    return 1', '}', '#end'].join('\n')
    expect(roundTrip(source)).toBe(source)
  })

  test('a multiline condition and its body stay one flow', () => {
    const source = [
      '#if',
      'return userCount > 1',
      '#then',
      'Additional instructions',
      '#endif',
    ].join('\n')
    expect(roundTrip(source)).toBe(source)
  })

  test('single-line directives round-trip without blank lines', () => {
    const source = ['#if userCount > 1', 'Be concise.', '#endif'].join('\n')
    expect(roundTrip(source)).toBe(source)
  })
})

describe('editor markdown trailing whitespace', () => {
  test('strips whitespace left at the end of a line', () => {
    expect(roundTrip('lorem ipsum   \n\ndolor')).toBe('lorem ipsum\n\ndolor')
    expect(roundTrip('- one  \n- two\t')).toBe('- one\n- two')

  })

  test('writes hard breaks as plain newlines', () => {
    const e = open('first')
    e.commands.focus('end')
    e.commands.setHardBreak()
    e.commands.insertContent('second')
    expect(serializeDocumentToMarkdown(e)).toBe('first\nsecond')
  })

  // ProseMirror rebuilds every edited block from the DOM, turning the newlines
  // in it into hard break nodes. Serializing those as `  \n` grew two spaces
  // per line that were never typed and could not be deleted.
  test('uses a paragraph per imported line after a DOM round trip', () => {
    const source = 'one\n\ntwo\nthree'
    const reopened = reopenFromDom(open(source))

    expect(reopened.state.doc.content.content.map((node) => node.textContent))
      .toEqual(['one', '', 'two', 'three'])
    expect(serializeDocumentToMarkdown(reopened)).toBe(source)
  })

  test('keeps whitespace inside code blocks', () => {
    expect(roundTrip('```ts\nconst a = 1   \n```')).toBe(
      '```ts\nconst a = 1   \n```',
    )
    expect(roundTrip('```\ntrailing  \n```\n\ntext  ')).toBe(
      '```\ntrailing  \n```\n\ntext',
    )
  })
})

/** Selects everything, the way Ctrl+A before a copy does. */
function selectAll(source: Editor): Editor {
  source.commands.setTextSelection({
    from: 0,
    to: source.state.doc.content.size,
  })
  return source
}

/** Serializes the current selection the way a copy writes it out. */
function copy(source: Editor): string {
  return serializeSliceToMarkdown(
    source,
    source.state.selection.content(),
  )
}

describe('clipboard text', () => {
  test('copies blocks as single newlines, hard breaks included', () => {
    const e = selectAll(open('first\nsecond'))
    expect(copy(e)).toBe('first\nsecond')
  })

  test('copies blocks with the blank line between them', () => {
    expect(copy(selectAll(open('first\n\nsecond')))).toBe('first\n\nsecond')
  })

  test('keeps the markdown of the selection', () => {
    expect(copy(selectAll(open('**bold** and *italic*')))).toBe(
      '**bold** and *italic*',
    )
    expect(copy(selectAll(open('# Head\n\n- one\n- two')))).toBe(
      '# Head\n\n- one\n- two',
    )
  })

  test('keeps an attachment target when copying its rendered link', () => {
    const link = '[📎 notes.txt](attachment:token/notes.txt)'
    expect(copy(selectAll(open(link)))).toBe(link)
  })

  test('keeps literal html', () => {
    expect(copy(selectAll(open('a <strong>bold</strong> word')))).toBe(
      'a <strong>bold</strong> word',
    )
  })

  test('copies a partial selection with its marks', () => {
    const e = open('one **two three** four')
    // Within the bold text, stopping halfway through its last word
    e.commands.setTextSelection({ from: 5, to: 12 })
    expect(copy(e)).toBe('**two thr**')
  })

  test('keeps the whitespace at the edges of the selection', () => {
    const e = open('lorem ipsum dolor')
    e.commands.setTextSelection({ from: 7, to: 13 })
    expect(copy(e)).toBe('ipsum ')
  })

  test('copies a trailing hard break as a newline', () => {
    const e = open('first')
    e.commands.focus('end')
    e.commands.setHardBreak()
    expect(copy(selectAll(e))).toBe('first\n')
  })

  test('copies code inside a code block verbatim', () => {
    const e = open('```ts\nconst a = 1\n```')
    e.commands.setTextSelection({ from: 1, to: e.state.doc.content.size - 1 })
    expect(copy(e)).toBe('const a = 1')
  })

  test('copies a code block with its fence alongside other blocks', () => {
    const source = 'text\n\n```ts\nconst a = 1\n```'
    expect(copy(selectAll(open(source)))).toBe(source)
  })
})
