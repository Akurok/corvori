/// <reference types="bun-types" />
import { BlockOpeners } from '@/lib/tiptap/extensions/block-openers'
import { HardBreakKeys } from '@/lib/tiptap/extensions/hard-break'
import { BlockNewline } from '@/lib/tiptap/extensions/line-breaks'
import { Markdown } from '@/lib/tiptap/extensions/markdown'
import { editorKit } from '@/lib/tiptap/kit'
import { serializeDocumentToMarkdown } from '@/lib/tiptap/serialize'
import { Editor } from '@tiptap/react'
import { StarterKit } from '@tiptap/starter-kit'
import { afterEach, describe, expect, test } from 'bun:test'
import { setupDom } from '~/tests/setup/dom'

setupDom()

let editor: Editor | undefined

afterEach(() => {
  editor?.destroy()
  editor = undefined
})

function open(markdown: string): Editor {
  // Mirrors how `editorKit` composes the shortcut-relevant extensions
  editor = new Editor({
    extensions: [
      StarterKit.configure({ codeBlock: false, hardBreak: false }),
      Markdown,
      BlockNewline,
      HardBreakKeys,
      BlockOpeners,
    ],
    content: markdown,
    contentType: 'markdown',
  })
  return editor
}

/** Drops the caret at the start of the line holding `needle`. */
function caretAtLineStart(e: Editor, needle: string): void {
  let pos = -1
  e.state.doc.descendants((node, at) => {
    if (pos < 0 && node.isText && node.text?.startsWith(needle)) pos = at
  })
  e.commands.setTextSelection(pos)
}

/** Presses Backspace through the editor's key handlers. */
function press({ view }: Editor, key: string): void {
  const event = new KeyboardEvent('keydown', { key: key === 'Shift-Enter' ? 'Enter' : key, shiftKey: key === 'Shift-Enter' })
  view.someProp('handleKeyDown', (handle) => handle(view, event))
}

describe('BlockNewline', () => {
  test('Enter splits a paragraph at the caret', () => {
    const e = open('a')
    e.commands.focus('end')
    press(e, 'Enter')
    e.commands.insertContent('b')
    expect(serializeDocumentToMarkdown(e)).toBe('a\nb')
  })

  test('Enter twice still makes a blank line', () => {
    const e = open('a')
    e.commands.focus('end')
    press(e, 'Enter')
    press(e, 'Enter')
    e.commands.insertContent('b')
    expect(serializeDocumentToMarkdown(e)).toBe('a\n\nb')
  })

  test('Enter in a list still makes a list item', () => {
    const e = open('- one')
    e.commands.focus('end')
    press(e, 'Enter')
    e.commands.insertContent('two')
    expect(serializeDocumentToMarkdown(e)).toBe('- one\n- two')
  })

  test('Backspace joins adjacent prose lines', () => {
    const e = open('a\nb')
    caretAtLineStart(e, 'b')
    press(e, 'Backspace')
    expect(serializeDocumentToMarkdown(e)).toBe('ab')
  })

  // Deleting the break itself is the browser's own Backspace, which happy-dom
  // does not emulate; all that matters here is that we leave it alone.
  test('Backspace inside a line is left to the browser', () => {
    const e = open('a\n\nb')
    caretAtLineStart(e, 'b')
    e.commands.setTextSelection(e.state.selection.from + 1)
    const afterFirst = serializeDocumentToMarkdown(e)
    press(e, 'Backspace')
    expect(serializeDocumentToMarkdown(e)).toBe(afterFirst)
  })

  test('Backspace clears the bullet before removing its blank line', () => {
    const prose = 'A few things:'
    const item = 'item'
    editor = new Editor({
      extensions: editorKit(),
      content: `${prose}\n\n- ${item}`,
      contentType: 'markdown',
    })
    const e = editor
    caretAtLineStart(e, item)
    const { from } = e.state.selection
    e.commands.deleteRange({ from, to: from + item.length })
    expect(e.state.selection.$from.parent.content.size).toBe(0)
    expect(e.state.doc.lastChild?.type.name).toBe('bulletList')

    press(e, 'Backspace')

    expect(e.state.doc.childCount).toBe(3)
    expect(e.state.doc.lastChild?.type.name).toBe('paragraph')
    expect(e.state.selection.$from.parent.content.size).toBe(0)

    press(e, 'Backspace')

    expect(e.state.doc.childCount).toBe(2)
    press(e, 'Backspace')
    expect(e.state.doc.childCount).toBe(1)
    expect(e.state.doc.firstChild?.textContent).toBe(prose)
    expect(e.state.selection.from).toBe(prose.length + 1)
  })

  test.each([
    ['# Head', 1],
    ['- one', 2],
    ['1. one\n\nBody', 2],
  ] as const)('one Backspace removes the empty line after %j',
    (markdown, enters) => {
      editor = new Editor({
        extensions: editorKit(),
        content: markdown,
        contentType: 'markdown',
      })
      const e = editor
      const original = e.state.doc.toJSON()
      e.commands.selectTextblockEnd()
      const blockEnd = e.state.selection.from
      for (let count = 0; count < enters; count++) {
        press(e, 'Enter')
      }
      expect(e.state.selection.$from.depth).toBe(1)
      expect(e.state.selection.$from.parent.content.size).toBe(0)

      press(e, 'Backspace')

      expect(e.state.doc.toJSON()).toEqual(original)
      expect(e.state.selection.from).toBe(blockEnd)
    })

  test('Backspace removes the blank line between a heading and prose', () => {
    const e = open('# Head\n\nbody')
    caretAtLineStart(e, 'body')
    press(e, 'Backspace')
    expect(serializeDocumentToMarkdown(e)).toBe('# Head\nbody')
  })
})

for (const key of ['Enter', 'Shift-Enter']) {
  test(`${key} twice exits a quote without leaving an empty block`, () => {
    editor = new Editor({
      extensions: editorKit(),
      content: '> quoted',
      contentType: 'markdown',
    })
    const e = editor
    e.commands.selectTextblockEnd()
    press(e, key)
    press(e, key)
    e.commands.insertContent('outside')

    expect(e.state.doc.firstChild?.childCount).toBe(1)
    expect(e.state.doc.child(1).textContent).toBe('outside')
    expect(e.state.doc.child(1).type.name).toBe('paragraph')
  })
}

// Whichever chord sends, the other must escape headers and lists exactly like
// plain Enter would instead of trapping the caret with a break inside them
describe('Shift+Enter', () => {
  test('inserts a line break just like Enter', () => {
    const e = open('a')
    e.commands.focus('end')
    press(e, 'Shift-Enter')
    e.commands.insertContent('b')
    expect(serializeDocumentToMarkdown(e)).toBe('a\nb')
  })

  test('in a list still makes a list item', () => {
    const e = open('- one')
    e.commands.focus('end')
    press(e, 'Shift-Enter')
    e.commands.insertContent('two')
    expect(serializeDocumentToMarkdown(e)).toBe('- one\n- two')
  })

  test('leaves an empty list item like Enter', () => {
    const e = open('- one')
    e.commands.focus('end')
    press(e, 'Shift-Enter')
    press(e, 'Shift-Enter')
    e.commands.insertContent('out')
    expect(serializeDocumentToMarkdown(e)).toBe('- one\n\nout')
  })

  test('leaves a heading like Enter', () => {
    const e = open('# Head')
    e.commands.focus('end')
    press(e, 'Shift-Enter')
    e.commands.insertContent('body')
    expect(serializeDocumentToMarkdown(e)).toBe('# Head\nbody')
  })
})
