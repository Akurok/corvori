/// <reference types="bun-types" />
import { editorKit } from '@/lib/tiptap/kit'
import { serializeDocumentToMarkdown } from '@/lib/tiptap/serialize'
import { Editor } from '@tiptap/core'
import { afterEach, expect, test } from 'bun:test'
import { setupDom } from '~/tests/setup/dom'

setupDom()
const editors: Editor[] = []
afterEach(() => {
  for (const editor of editors.splice(0)) editor.destroy()
})

function open(content: string): Editor {
  const editor = new Editor({
    extensions: editorKit({ math: 'single', tables: true }),
    content,
    contentType: 'markdown',
  })
  editors.push(editor)
  return editor
}

function focus(editor: Editor, focused = true): void {
  const name = focused ? 'focus' : 'blur'
  editor.view.someProp('handleDOMEvents', (handlers) => {
    handlers[name]?.(editor.view, new FocusEvent(name))
    return false
  })
}

test.each([
  '**bold** and _italic_ and ~~strike~~ and `code`',
  '__bold__ *italic* ~strike~',
  '**outer *inner* text**',
  '***nested***',
  'before \\*literal\\* and **bold**',
  'a `` code ` with ticks `` b',
  '` **literal** $x$ <b>hi</b> `',
  '[**label**](attachment:token/file)',
  '*unfinished',
  '**first\nsecond**',
  'https://example.com and <https://example.com> and www.example.com',
])('round trips %s through real marks', (source) => {
  const editor = open(source)
  expect(serializeDocumentToMarkdown(editor)).toBe(source)
  expect(open(source).getJSON()).toEqual(editor.getJSON())
  expect(editor.view.dom.querySelector('.md-source-delimiter')).toBeNull()
})

test('reveals only the touched mark group without producing updates or history', () => {
  const editor = open('**outer *inner* text** and ~~strike~~')
  expect(editor.view.dom.querySelector('strong em')?.textContent).toBe('inner')
  let updates = 0
  editor.on('update', () => {
    updates++
  })
  focus(editor)
  editor.commands.setTextSelection(9)
  expect(editor.state.doc.textContent).toBe('**outer *inner* text** and strike')
  expect(editor.view.dom.querySelector('.md-source-italic')?.textContent).toBe('inner')
  expect(editor.view.dom.querySelector('s')?.textContent).toBe('strike')
  focus(editor, false)
  expect(editor.state.doc.textContent).toBe('outer inner text and strike')
  expect(updates).toBe(0)
  expect(editor.can().undo()).toBe(false)
})

test('edits a revealed link and restores a native link when leaving', () => {
  const editor = open('[Kyoto](<https://example.com/a(b)> "Visit")')
  expect(editor.view.dom.querySelector('a')?.textContent).toBe('Kyoto')
  focus(editor)
  editor.commands.setTextSelection(3)
  const source = editor.state.doc.textContent
  const url = source.indexOf('example.com') + 1
  editor.view.dispatch(editor.state.tr.insertText('museum.example', url, url + 11))
  focus(editor, false)
  expect(serializeDocumentToMarkdown(editor)).toBe(
    '[Kyoto](<https://museum.example/a(b)> "Visit")',
  )
  expect(editor.view.dom.querySelector('a')?.getAttribute('href')).toBe(
    'https://museum.example/a(b)',
  )
})

test('revealed heading hashes change its level and can be removed entirely', () => {
  const editor = open('## Topic\n\nBody')
  expect(editor.state.doc.firstChild?.textContent).toBe('Topic')
  focus(editor)
  expect(editor.state.doc.firstChild?.textContent).toBe('## Topic')
  editor.view.dispatch(editor.state.tr.delete(1, 2))
  expect(editor.state.doc.firstChild?.attrs.level).toBe(1)
  editor.view.dispatch(editor.state.tr.insertText('##', 1))
  expect(editor.state.doc.firstChild?.attrs.level).toBe(3)
  editor.view.dispatch(editor.state.tr.delete(1, 5))
  focus(editor, false)
  expect(editor.state.doc.firstChild?.type.name).toBe('paragraph')
  expect(serializeDocumentToMarkdown(editor)).toBe('Topic\n\nBody')
})

test('style toggles collapse the selection before using native marks', () => {
  const editor = open('before **word** after')
  focus(editor)
  editor.commands.setTextSelection({ from: 8, to: 12 })
  expect(editor.state.doc.textContent).toBe('before **word** after')
  editor.view.someProp('handleKeyDown',
    (handle) =>
      handle(editor.view, new KeyboardEvent('keydown', { key: 'b', ctrlKey: true })))
  expect(serializeDocumentToMarkdown(editor)).toBe('before word after')
  editor.view.someProp('handleKeyDown',
    (handle) =>
      handle(editor.view, new KeyboardEvent('keydown', { key: 'b', ctrlKey: true })))
  expect(serializeDocumentToMarkdown(editor)).toBe('before **word** after')
})

test('source rewrites preserve undo and redo across selection changes', () => {
  const editor = open('**bold** and `code`')
  focus(editor)
  editor.commands.setTextSelection(3)
  const at = editor.state.selection.from
  editor.view.dispatch(editor.state.tr.insertText('X', at))
  expect(serializeDocumentToMarkdown(editor)).toBe('**boXld** and `code`')
  editor.commands.setTextSelection(11)
  expect(editor.commands.undo()).toBe(true)
  expect(serializeDocumentToMarkdown(editor)).toBe('**bold** and `code`')
  editor.commands.setTextSelection(editor.state.doc.textContent.indexOf('code') + 2)
  expect(editor.state.doc.textContent).toContain('`code`')
  expect(editor.commands.redo()).toBe(true)
  expect(serializeDocumentToMarkdown(editor)).toBe('**boXld** and `code`')
  expect(editor.commands.undo()).toBe(true)
  expect(editor.commands.undo()).toBe(false)
})

test('repeated cursor moves across spans stay undoable across headings and quotes', () => {
  const source = '## Head\n\n> **one** and *two*\n\n~~three~~ and `four`'
  const editor = open(source)
  focus(editor)
  const posOf = (needle: string) => {
    let found = -1
    editor.state.doc.descendants((node, pos) => {
      if (found === -1 && node.isText && node.text?.includes(needle)) {
        found = pos + node.text.indexOf(needle) + 1
      }
    })
    return found
  }

  for (let i = 0; i < 4; i++) {
    editor.commands.setTextSelection(posOf('Head'))
    editor.commands.setTextSelection(posOf('one'))
    editor.commands.setTextSelection(posOf('two'))
    editor.commands.setTextSelection(posOf('three'))
  }

  // Edit inside the blockquote after traversing many formatted spans.
  editor.commands.setTextSelection(posOf('one'))
  const caret = editor.state.selection.from
  editor.view.dispatch(editor.state.tr.insertText('X', caret))
  expect(serializeDocumentToMarkdown(editor)).toContain('**oXne**')

  // Move away so sourcePresentation collapses before undo.
  editor.commands.setTextSelection(posOf('four'))
  expect(editor.commands.undo()).toBe(true)
  expect(serializeDocumentToMarkdown(editor)).toBe(source)
  expect(editor.commands.redo()).toBe(true)
  expect(serializeDocumentToMarkdown(editor)).toContain('**oXne**')
})

test('revealing formatting above HTML and math previews keeps their DOM nodes and click targets', () => {
  const editor = open('**bold**\n\nhello <b>tag</b> and $x^2$ end')
  const htmlEl = editor.view.dom.querySelector('.html-preview')
  const mathEl = editor.view.dom.querySelector('.math-preview')
  expect(htmlEl).not.toBeNull()
  expect(mathEl).not.toBeNull()

  // Focus and move into **bold** on line 1 (inserts 4 delimiter chars above line 2).
  focus(editor)
  editor.commands.setTextSelection(3)
  expect(editor.state.doc.firstChild?.textContent).toBe('**bold**')
  expect(editor.view.dom.querySelector('.html-preview')).toBe(htmlEl)
  expect(editor.view.dom.querySelector('.math-preview')).toBe(mathEl)

  // Clicking the shifted math preview still jumps to its live end position and reveals it.
  mathEl!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true, cancelable: true }))
  expect(editor.view.dom.querySelector('.math-preview')).toBeNull()
  expect(editor.state.doc.textContent).toContain('$x^2$')
})
