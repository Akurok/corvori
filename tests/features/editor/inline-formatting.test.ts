/// <reference types="bun-types" />
import { InterpreterInput } from '@/lib/tiptap/extensions/interpreter-input'
import { type EditorKitOptions, editorKit } from '@/lib/tiptap/kit'
import { pasteMarkdownText } from '@/lib/tiptap/paste'
import {
  serializeDocumentToMarkdown,
} from '@/lib/tiptap/serialize'
import { attachmentShareUrl } from '@cv/core/attachments'
import { Editor } from '@tiptap/core'
import { afterEach, expect, test } from 'bun:test'
import { setupDom } from '~/tests/setup/dom'

setupDom()
let editor: Editor | undefined
afterEach(() => {
  editor?.destroy()
  editor = undefined
})

function open(content = '', options: EditorKitOptions = {}): Editor {
  editor = new Editor({
    extensions: [...editorKit(options), InterpreterInput],
    content,
    contentType: 'markdown',
  })
  return editor
}

function type(e: Editor, text: string): void {
  for (const char of text) {
    const { from, to } = e.state.selection
    const insert = () => e.state.tr.insertText(char, from, to)
    const handled = e.view.someProp('handleTextInput', (fn) =>
      fn(e.view, from, to, char, insert),
    )
    if (!handled) e.view.dispatch(insert())
  }
}

function enter(e: Editor, modifiers: KeyboardEventInit = {}): void {
  const event = new KeyboardEvent('keydown', { key: 'Enter', ...modifiers })
  e.view.someProp('handleKeyDown', (fn) => fn(e.view, event))
}

test('undoing a typed heading restores its literal Markdown opener', () => {
  const e = open()
  type(e, '### ')
  expect(e.state.doc.firstChild?.attrs.level).toBe(3)
  expect(e.commands.undoInputRule()).toBe(true)
  expect(e.state.doc.firstChild?.type.name).toBe('paragraph')
  expect(e.state.doc.firstChild?.textContent).toBe('### ')
})

test('typing emphasis at the end of a new paragraph serializes its markers', () => {
  const e = open('previous')
  e.commands.setTextSelection(9)
  enter(e)
  type(e, 'abc *test*')
  expect(e.state.selection.$from.parent.textContent).toBe('abc test')
  expect(e.view.dom.querySelector('em')?.textContent).toBe('test')
  expect(serializeDocumentToMarkdown(e)).toBe('previous\nabc *test*')
})

test('an unfinished emphasis does not span a line break while typing', () => {
  const e = open()
  type(e, '*test')
  enter(e)
  type(e, 'test*')
  expect(serializeDocumentToMarkdown(e)).toBe('*test\ntest*')
  expect(e.state.doc.firstChild?.firstChild?.marks.length).toBe(0)
  expect(e.state.doc.firstChild?.lastChild?.marks.length).toBe(0)
})

test('splitting a styled span extends its mark to both paragraphs', () => {
  const e = open('*testing*')
  e.commands.setTextSelection(5)
  enter(e)
  expect(serializeDocumentToMarkdown(e)).toBe('*test*\n*ing*')
})

test('an unfinished emphasis does not span a line break after reopening', () => {
  const e = open('*test\ntest*')
  expect(e.state.doc.firstChild?.firstChild?.marks.length).toBe(0)
})

test('reopened blank lines are editable paragraphs', () => {
  const e = open('one\n\ntwo')
  expect(e.state.doc.children.map((node) => node.textContent)).toEqual([
    'one', '', 'two',
  ])
  e.commands.setTextSelection(e.state.doc.child(0).nodeSize + 1)
  type(e, 'middle')
  expect(serializeDocumentToMarkdown(e)).toBe('one\nmiddle\ntwo')
})

for (const [name, delimiter] of [
  ['bold', '**'],
  ['italic', '*'],
  ['italic', '_'],
  ['strike', '~~'],
  ['code', '`'],
]) {
  test(`${delimiter} shortcut works immediately after a paragraph split`, () => {
    const e = open('previous')
    e.commands.setTextSelection(9)
    enter(e)
    type(e, `${delimiter}test${delimiter}`)
    expect(e.state.selection.$from.parent.lastChild?.text).toBe('test')
    expect(e.state.selection.$from.parent.lastChild?.marks[0]?.type.name).toBe(name)
    expect(serializeDocumentToMarkdown(e)).toBe(`previous\n${delimiter}test${delimiter}`)
  })
}

for (const delimiter of ['*', '**', '~~']) {
  test(`${delimiter} cannot match across a parsed newline`, () => {
    const e = open(`${delimiter}first\nsecond`)
    e.commands.setTextSelection(e.state.doc.content.size - 1)
    type(e, delimiter)
    expect(
      e.getJSON().content?.[0]?.content?.every((node) => !node.marks?.length),
    ).toBe(true)
  })
}

for (const count of [2, 4]) {
  test(`${count} typed newlines survive reopening as editable breaks`, () => {
    const e = open('one')
    e.commands.setTextSelection(4)
    for (let index = 0; index < count; index++) enter(e)
    type(e, 'two')
    const doc = e.getJSON()
    const saved = serializeDocumentToMarkdown(e)
    expect(saved).toBe(`one${'\n'.repeat(count)}two`)
    e.commands.setContent(saved, { contentType: 'markdown' })
    expect(e.getJSON()).toEqual(doc)
  })
}

test('explicit blank lines survive serialization', () => {
  const e = open('one\n\ntwo')
  expect(serializeDocumentToMarkdown(e)).toBe('one\n\ntwo')
})

test('multiline composer paste preserves its blank lines', () => {
  const e = open('')
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', 'one\n\ntwo\n\n\nthree')
  expect(
    pasteMarkdownText(e, new ClipboardEvent('paste', { clipboardData })),
  ).toBe(true)
  expect(serializeDocumentToMarkdown(e)).toBe('one\n\ntwo\n\n\nthree')
})

test('composer paste keeps quote boundaries and code rows when reopened', () => {
  const e = open('')
  const source = [
    '> Quote',
    '> ```ts',
    '> const one = 1',
    '>',
    '> const two = 2',
    '> ```',
    '> Quoted ending',
    'Outside',
    '',
    '```ts',
    'const one = 1',
    '',
    'const two = 2',
    '```',
  ].join('\n')
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', source)

  expect(
    pasteMarkdownText(e, new ClipboardEvent('paste', { clipboardData })),
  ).toBe(true)
  const saved = serializeDocumentToMarkdown(e)
  expect(saved).toContain('> Quoted ending\n\nOutside')
  e.commands.setContent(saved, { contentType: 'markdown' })
  const quote = e.state.doc.firstChild!
  expect(quote.type.name).toBe('blockquote')
  const code = 'const one = 1\n\nconst two = 2'
  expect(quote.children.find((node) => node.type.name === 'codeBlock')?.textContent).toBe(code)
  expect(quote.lastChild?.textContent).toBe('Quoted ending')
  expect(e.state.doc.child(2).textContent).toBe('Outside')
  const standalone = e.state.doc.children.find((node) =>
    node.type.name === 'codeBlock'
  )
  expect(standalone?.textContent).toBe(code)
})

test('single-line public attachment URL stays with the native paste handler', () => {
  const e = open('')
  const clipboardData = new DataTransfer()
  const url = 'https://example.test/api/storage/key'
  clipboardData.setData('text/plain', attachmentShareUrl(url, 'file1'))

  expect(
    pasteMarkdownText(e, new ClipboardEvent('paste', { clipboardData })),
  ).toBe(false)
})

test('ordinary single-line paste stays with the native handler', () => {
  const e = open('')
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', '**ordinary text**')

  expect(
    pasteMarkdownText(e, new ClipboardEvent('paste', { clipboardData })),
  ).toBe(false)
})

test('standalone HTML previews retain their own block', () => {
  const source = 'intro\n\n<div>\n<b>test</b>\n</div>'
  const e = open(source)
  expect(e.state.doc.children.map((node) => node.textContent)).toEqual([
    'intro', '', '<div>', '<b>test</b>', '</div>',
  ])
  expect(serializeDocumentToMarkdown(e)).toBe(source)
})

test.each([true, false])('external table paste retains its rows with tables=%s', (tables) => {
  const e = open('replace this', { tables })
  e.commands.selectAll()
  const source = '| Name | Value |\n| --- | --- |\n| Alpha | 12 |'
  const clipboardData = new DataTransfer()
  clipboardData.setData('text/plain', source)
  expect(pasteMarkdownText(e, new ClipboardEvent('paste', { clipboardData }))).toBe(true)
  expect(e.state.doc.firstChild?.type.name).toBe(tables ? 'table' : 'paragraph')
  expect(serializeDocumentToMarkdown(e)).toMatch(/\| Alpha +\| 12 +\|/)
})
